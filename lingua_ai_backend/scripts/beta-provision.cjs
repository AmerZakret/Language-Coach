// Private operator console. Use the compiled Mongo application and its write admission.
const { isDeepStrictEqual } = require('node:util');
const { Types } = require('mongoose');
const { getConnectionToken } = require('@nestjs/mongoose');
const { allLessons } = require('../dist/src/lessons/data');
const { MutationTimeline } = require('../dist/src/operations/mutation-timeline');
const { ReadinessService } = require('../dist/src/operations/readiness.service');
const { isTimelineId } = require('../dist/src/operations/timeline-contract');
const { CommunityPostSchema } = require('../dist/src/community/schemas/community-post.schema');
const { betaIndexes } = require('../dist/src/beta/beta-records');

// Print the exact DDL for an operator's index change review without connecting.
function indexPlan() {
  return [
    { createIndexes: 'betarecords', indexes: betaIndexes },
    { createIndexes: 'communityposts', indexes: CommunityPostSchema.indexes().map(([key]) => ({
      key, name: Object.entries(key).map(([field, direction]) => field + '_' + direction).join('_'),
    })) },
    { createIndexes: 'lessons', indexes: [{ key: { id: 1 }, name: 'id_1', unique: true }] },
  ];
}

async function provision(app, env, apply = false) {
  const role = env.BETA_STAFF_ROLE;
  if (!['moderator', 'privacyOperator'].includes(role) ||
      !/^[a-f0-9]{24}$/.test(env.BETA_STAFF_ID ?? '') || !isTimelineId(env.DATA_TIMELINE_ID)) {
    throw new Error('Expected a verified registered member ID, one staff role and a timeline');
  }
  const db = app.get(getConnectionToken()).db;
  const readiness = app.get(ReadinessService);
  await readiness.refresh();
  if (readiness.snapshot().status !== 'ready') throw new Error('Database or application unavailable');
  for (const [name, expected] of [
    ['betarecords', betaIndexes],
    ['communityposts', CommunityPostSchema.indexes().map(([key]) => ({ key }))],
  ]) {
    const actual = await db.collection(name).listIndexes({ maxTimeMS: 4000 }).toArray();
    if (actual.some(i => i.expireAfterSeconds !== undefined &&
      !(name === 'betarecords' && isDeepStrictEqual(i.key, { expiresAt: 1 }) && i.expireAfterSeconds === 0))) {
      throw new Error('Unexpected expiration index on ' + name);
    }
    for (const spec of expected) {
      if (!actual.some(i => JSON.stringify(i.key) === JSON.stringify(spec.key) &&
        !i.unique && !i.sparse && !i.hidden && !i.partialFilterExpression &&
        (!i.collation || i.collation.locale === 'simple') && i.expireAfterSeconds === spec.expireAfterSeconds)) {
        throw new Error('Provision required index on ' + name + ' ' + JSON.stringify(spec.key));
      }
    }
  }
  const lessonIndexes = await db.collection('lessons').listIndexes({ maxTimeMS: 4000 }).toArray();
  if (!lessonIndexes.some(i => isDeepStrictEqual(i.key, { id: 1 }) && i.unique &&
      !i.sparse && !i.partialFilterExpression && (!i.collation || i.collation.locale === 'simple'))) {
    throw new Error('Unique lesson ID index required');
  }
  const member = { _id: new Types.ObjectId(env.BETA_STAFF_ID), isGuest: false,
    deletedAt: null, restrictedAt: null };
  const work = async session => {
    const options = { session, maxTimeMS: 4000 };
    const staff = await db.collection('users').findOne(member, { ...options, projection: { betaRoles: 1 } });
    if (!staff) throw new Error('Verified staff account unavailable');
    const catalog = db.collection('lessons');
    if (await catalog.findOne({ id: { $nin: allLessons.map(lesson => lesson.id) } }, options)) {
      throw new Error('Unexpected lessons in beta catalog');
    }
    for (const lesson of allLessons) {
      const row = await catalog.findOne({ id: lesson.id }, options);
      if (!row && apply) await catalog.insertOne({ ...lesson }, options);
      else if (!row || !Object.keys(lesson).every(key => {
        if (key !== 'questions') return isDeepStrictEqual(row[key], lesson[key]);
        return Array.isArray(row.questions) && isDeepStrictEqual(row.questions.map(({ _id, ...question }) => question), lesson.questions);
      })) throw new Error('Missing or conflicting approved lesson ' + lesson.id);
    }
    if (!staff.betaRoles?.includes(role)) {
      if (!apply) throw new Error('Staff role needs provisioning');
      await db.collection('users').updateOne(member, { $addToSet: { betaRoles: role } }, options);
    }
  };
  if (!apply) return work(undefined);
  const timeline = app.get(MutationTimeline);
  const admission = await timeline.admit({ 'x-client-protocol': '2', 'x-data-timeline': env.DATA_TIMELINE_ID });
  await timeline.transaction('beta-provision', work, admission);
}

async function main() {
  const mode = process.argv[2] ?? 'verify';
  if (mode === 'index-plan') {
    console.log(JSON.stringify(indexPlan(), null, 2));
    return;
  }
  if (!['verify', 'apply'].includes(mode) || process.env.NODE_ENV !== 'production' ||
      !process.env.BETA_EXPECT_DATABASE || process.env.APPLICATION_PG_MODE ||
      (mode === 'apply' && process.env.BETA_OPERATOR_INTENT !== 'PROVISION_VERIFIED_MEMBER_AND_CATALOG')) {
    throw new Error('Invalid operator configuration');
  }
  const uri = new URL(process.env.MONGODB_URI);
  if (!['mongodb:', 'mongodb+srv:'].includes(uri.protocol) || uri.pathname !== '/' + process.env.BETA_EXPECT_DATABASE) {
    throw new Error('Unexpected operator database');
  }
  const { NestFactory } = require('@nestjs/core');
  const { AppModule } = require('../dist/src/app.module');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: false, abortOnError: false });
  try { await provision(app, process.env, mode === 'apply'); }
  finally { await app.close(); }
  console.log('Verified beta prerequisites');
}
if (require.main === module) main().catch(() => {
  console.error('Beta provisioning failed. Check database, indexes, staff identity, catalog and write admission.');
  process.exitCode = 1;
});
module.exports = { provision };
