import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleInit,
  UnauthorizedException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection, Types } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { compare } from 'bcrypt';
import { MutationTimeline } from '../operations/mutation-timeline';
import {
  activePost,
  betaRecords,
  betaIndexes,
  recordId,
  sessionRecordId,
} from './beta-records';
import { ReportDto, ResolutionDto } from './beta.dto';
import { WritingReportProof } from './writing-report-proof';

const day = 24 * 60 * 60 * 1000;
const maxAccountRows = 5000;

export function objectId(value: string): Types.ObjectId {
  if (!/^[a-f\d]{24}$/i.test(value))
    throw new BadRequestException('Invalid identifier.');
  return new Types.ObjectId(value);
}

@Injectable()
export class BetaService implements OnModuleInit {
  constructor(
    @InjectConnection() private readonly mongo: Connection,
    private readonly config: ConfigService,
    private readonly timeline: MutationTimeline,
    private readonly proofs: WritingReportProof,
  ) {}

  private get db() {
    return this.mongo.db!;
  }
  private get records() {
    return betaRecords(this.mongo);
  }

  async onModuleInit() {
    if (
      this.config.get('NODE_ENV') !== 'production' &&
      this.config.get('TIMELINE_AUTHORITY_MODE') !== 'DURABLE_REQUIRED' &&
      this.config.get('DEPLOYMENT_PROFILE') !== 'DURABLE_REQUIRED'
    ) {
      await this.records.createIndexes(betaIndexes);
    }
  }

  private async staff(
    owner: string,
    role: 'moderator' | 'privacyOperator',
    session?: ClientSession,
  ) {
    const member = await this.db.collection('users').findOne(
      {
        _id: objectId(owner),
        betaRoles: role,
        restrictedAt: null,
        deletedAt: null,
      },
      { projection: { _id: 1 }, maxTimeMS: 4000, session },
    );
    if (!member) throw new ForbiddenException();
  }

  async logout(owner: string, bearer: string) {
    await this.timeline.transaction('account-logout', async (session) => {
      await this.records.updateOne(
        { _id: sessionRecordId(bearer) },
        {
          $setOnInsert: {
            kind: 'revocation',
            targetOwner: owner,
            createdAt: new Date(),
            expiresAt: new Date(Date.now() + 8 * day),
          },
        },
        { session, upsert: true },
      );
    });
    return { revoked: true };
  }

  async blocks(owner: string) {
    const user = await this.db
      .collection<{ _id: Types.ObjectId; blockedUserIds?: string[] }>('users')
      .findOne(
        { _id: objectId(owner) },
        { projection: { blockedUserIds: 1 }, maxTimeMS: 4000 },
      );
    const ids = (user?.blockedUserIds ?? []).slice(0, 100);
    const users = await this.db
      .collection<{ _id: Types.ObjectId; name: string }>('users')
      .find(
        { _id: { $in: ids.map(objectId) }, deletedAt: null },
        { projection: { name: 1 }, maxTimeMS: 4000 },
      )
      .toArray();
    return {
      items: users.map(({ _id, name }) => ({ id: _id.toHexString(), name })),
    };
  }

  async setBlock(owner: string, target: string, blocked: boolean) {
    const targetId = objectId(target);
    if (targetId.toHexString() === owner)
      throw new BadRequestException('Cannot block yourself.');
    return this.timeline.transaction('community-block', async (session) => {
      const users = this.db.collection<{
        _id: Types.ObjectId;
        blockedUserIds?: string[];
      }>('users');
      const current = await users.findOne(
        { _id: objectId(owner) },
        { session, projection: { blockedUserIds: 1 } },
      );
      if (!current) throw new UnauthorizedException();
      const blocks = current.blockedUserIds ?? [];
      if (blocked && !blocks.includes(targetId.toHexString())) {
        if (blocks.length >= 100)
          throw new ConflictException('Block list capacity reached.');
        if (
          !(await users.findOne(
            { _id: targetId, deletedAt: null },
            { projection: { _id: 1 }, session },
          ))
        )
          throw new NotFoundException();
      }
      await users.updateOne(
        { _id: current._id },
        blocked
          ? { $addToSet: { blockedUserIds: targetId.toHexString() } }
          : { $pull: { blockedUserIds: targetId.toHexString() } },
        { session },
      );
      return { blocked };
    });
  }

  async report(owner: string, report: ReportDto) {
    const writing =
      report.kind === 'writing'
        ? this.proofs.verify(owner, report.target)
        : undefined;
    const target = writing?.id ?? objectId(report.target).toHexString();
    const id = recordId('report', owner, report.kind, target);
    return this.timeline.transaction('content-report', async (session) => {
      if (
        report.kind !== 'author' &&
        (await this.records.findOne(
          { _id: id },
          { projection: { _id: 1 }, session },
        ))
      ) {
        return { submitted: true };
      }
      let targetOwner = owner;
      let evidence = writing?.evidence;
      if (report.kind === 'chat') {
        const row = await this.db
          .collection<{ _id: Types.ObjectId; message: string }>('chatmessages')
          .findOne(
            {
              _id: objectId(target),
              userId: objectId(owner),
              role: 'assistant',
            },
            { projection: { message: 1 }, session },
          );
        if (!row) throw new NotFoundException();
        evidence = row.message.slice(0, 400);
      }
      if (report.kind === 'post' || report.kind === 'author') {
        const row = await this.db
          .collection<{ _id: Types.ObjectId; userId: string }>('communityposts')
          .findOne(
            { _id: objectId(target), ...activePost },
            { session, projection: { userId: 1 } },
          );
        if (!row) throw new NotFoundException();
        targetOwner = row.userId;
        if (report.kind === 'author' && targetOwner === owner)
          throw new BadRequestException();
        if (
          await this.db
            .collection('users')
            .findOne(
              { _id: objectId(owner), blockedUserIds: targetOwner },
              { session, projection: { _id: 1 } },
            )
        )
          throw new NotFoundException();
      }
      const reportId =
        report.kind === 'author'
          ? recordId('report', owner, 'author', targetOwner)
          : id;
      if (
        report.kind === 'author' &&
        (await this.records.findOne(
          { _id: reportId },
          { projection: { _id: 1 }, session },
        ))
      )
        return { submitted: true };
      if (
        (await this.records.countDocuments(
          { reporter: owner, createdAt: { $gte: new Date(Date.now() - day) } },
          { session, limit: 20, maxTimeMS: 4000 },
        )) >= 20
      ) {
        throw new HttpException(
          'Daily reporting limit reached.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      await this.records.updateOne(
        { _id: reportId },
        {
          $setOnInsert: {
            kind: report.kind,
            target,
            reporter: owner,
            targetOwner,
            status: 'pending',
            reason: report.reason,
            explanation: report.explanation?.trim() || undefined,
            evidence,
            createdAt: new Date(),
            expiresAt: new Date(Date.now() + 30 * day),
          },
        },
        { session, upsert: true, ignoreUndefined: true },
      );
      return { submitted: true };
    });
  }

  async pendingReports(owner: string) {
    await this.staff(owner, 'moderator');
    const reports = await this.records
      .find(
        {
          kind: { $in: ['post', 'author', 'chat', 'writing'] },
          status: 'pending',
        },
        {
          projection: {
            kind: 1,
            target: 1,
            reason: 1,
            explanation: 1,
            evidence: 1,
            createdAt: 1,
          },
          maxTimeMS: 4000,
        },
      )
      .sort({ createdAt: 1, _id: 1 })
      .limit(50)
      .toArray();
    const targets = reports
      .filter(
        (item) =>
          (item.kind === 'post' || item.kind === 'author') && item.target,
      )
      .map((item) => objectId(item.target!));
    const posts = await this.db
      .collection<{ _id: Types.ObjectId; text?: string; imageUrl?: string }>(
        'communityposts',
      )
      .find(
        { _id: { $in: targets } },
        { projection: { text: 1, imageUrl: 1 }, maxTimeMS: 4000 },
      )
      .toArray();
    const byId = new Map(posts.map((post) => [post._id.toHexString(), post]));
    return {
      items: reports.map((item) => ({
        id: item._id,
        kind: item.kind,
        reason: item.reason,
        explanation: item.explanation,
        evidence:
          item.evidence ?? byId.get(item.target ?? '')?.text?.slice(0, 1000),
        imageUrl: byId.get(item.target ?? '')?.imageUrl,
        createdAt: item.createdAt,
      })),
    };
  }

  async resolve(owner: string, id: string, action: ResolutionDto['action']) {
    if (!/^[a-f0-9]{64}$/.test(id))
      throw new BadRequestException('Invalid report ID.');
    return this.timeline.transaction('moderation-resolve', async (session) => {
      await this.staff(owner, 'moderator', session);
      const row = await this.records.findOne(
        { _id: id, kind: { $in: ['post', 'author', 'chat', 'writing'] } },
        { session },
      );
      if (!row) throw new NotFoundException();
      if (row.status === 'resolved') {
        if (row.outcome !== action) throw new ConflictException();
        return { outcome: action };
      }
      if (action === 'hide' || action === 'restrict') {
        if (
          (row.kind !== 'post' && row.kind !== 'author') ||
          !row.target ||
          !row.targetOwner
        )
          throw new BadRequestException();
        if (action === 'restrict') {
          const result = await this.db.collection('users').updateOne(
            {
              _id: objectId(row.targetOwner),
              betaRoles: { $nin: ['moderator', 'privacyOperator'] },
              deletedAt: null,
            },
            { $set: { restrictedAt: new Date() } },
            { session },
          );
          if (!result.matchedCount) throw new ForbiddenException();
        }
        await this.db
          .collection('communityposts')
          .updateOne(
            { _id: objectId(row.target), ...activePost },
            { $set: { hiddenAt: new Date() }, $inc: { revision: 1 } },
            { session },
          );
      }
      await this.records.updateOne(
        { _id: id },
        {
          $set: {
            status: 'resolved',
            outcome: action,
            operator: owner,
            resolvedAt: new Date(),
            expiresAt: new Date(Date.now() + 90 * day),
          },
          $unset: { evidence: '', explanation: '' },
        },
        { session },
      );
      return { outcome: action };
    });
  }

  async requestRecovery(email: string) {
    return this.timeline.transaction('account-recovery', async (session) => {
      const reference = randomUUID();
      await this.records.insertOne(
        {
          _id: reference,
          kind: 'recovery',
          status: 'pending',
          emailDigest: this.proofs.emailDigest(email),
          createdAt: new Date(),
          expiresAt: new Date(Date.now() + 14 * day),
        },
        { session },
      );
      return { reference };
    });
  }

  async deletionStatus(owner: string) {
    const row = await this.records.findOne(
      { _id: recordId('account-deletion', owner) },
      { projection: { status: 1, createdAt: 1 }, maxTimeMS: 4000 },
    );
    return { status: row?.status ?? 'none', requestedAt: row?.createdAt };
  }

  async requestDeletion(
    owner: string,
    password?: string,
    confirmGuestRemoval = false,
  ) {
    const members = this.db.collection<{
      _id: Types.ObjectId;
      isGuest?: boolean;
      passwordHash: string;
    }>('users');
    const user = await members.findOne(
      { _id: objectId(owner), deletedAt: null },
      { projection: { passwordHash: 1, isGuest: 1 }, maxTimeMS: 4000 },
    );
    if (!user) throw new ForbiddenException();
    const authorized =
      user.isGuest === true
        ? confirmGuestRemoval === true && password === undefined
        : !confirmGuestRemoval &&
          typeof password === 'string' &&
          (await compare(password, user.passwordHash));
    if (!authorized) throw new ForbiddenException();
    await this.timeline.transaction(
      'account-deletion-request',
      async (session) => {
        if (
          !(await members.findOne(
            {
              _id: user._id,
              passwordHash: user.passwordHash,
              isGuest: user.isGuest === true ? true : { $ne: true },
              deletedAt: null,
            },
            { session, projection: { _id: 1 } },
          ))
        )
          throw new ForbiddenException();
        await this.records.updateOne(
          { _id: recordId('account-deletion', owner) },
          {
            $setOnInsert: {
              kind: 'account-deletion',
              targetOwner: owner,
              status: 'pending',
              createdAt: new Date(),
            },
          },
          { session, upsert: true },
        );
      },
    );
    return { status: 'pending' };
  }

  async pendingDeletions(owner: string) {
    await this.staff(owner, 'privacyOperator');
    const items = await this.records
      .find(
        { kind: 'account-deletion', status: 'pending' },
        { projection: { targetOwner: 1, createdAt: 1 }, maxTimeMS: 4000 },
      )
      .sort({ createdAt: 1, _id: 1 })
      .limit(50)
      .toArray();
    return {
      items: items.map((item) => ({
        id: item.targetOwner,
        requestedAt: item.createdAt,
      })),
    };
  }

  async fulfillDeletion(operator: string, owner: string) {
    const target = objectId(owner);
    owner = target.toHexString();
    if (operator === owner) throw new ForbiddenException();
    return this.timeline.transaction(
      'account-deletion-process',
      async (session) => {
        await this.staff(operator, 'privacyOperator', session);
        const requestId = recordId('account-deletion', owner);
        const request = await this.records.findOne(
          { _id: requestId },
          { session },
        );
        if (!request) throw new NotFoundException();
        if (request.status === 'application_data_removed')
          return {
            status: request.status,
            physicalDisposition: 'operator_review_pending',
          };
        const members = this.db.collection('users');
        const user = await members.findOne(
          {
            _id: target,
            betaRoles: { $nin: ['moderator', 'privacyOperator'] },
          },
          { session, projection: { _id: 1, email: 1 } },
        );
        if (!user) throw new ForbiddenException();
        const collections = [
          'progresses',
          'progressresets',
          'learningattempts',
          'flashcards',
          'flashcardoperations',
          'chatmessages',
          'chatbarriers',
          'mutationreceipts',
          'communityposts',
        ];
        // A shared-object reference needs its existing operator reconciliation before unlink.
        if (
          this.config.get('UPLOAD_STORAGE_BACKEND') === 'S3' &&
          (await this.db
            .collection('communityposts')
            .findOne(
              { userId: owner, imageUrl: { $type: 'string' } },
              { session },
            ))
        )
          throw new ConflictException(
            'Shared media reconciliation is required.',
          );
        const filter = { userId: { $in: [owner, target] } };
        for (const collection of collections) {
          const rows = this.db.collection(collection);
          const count = await rows.countDocuments(filter, {
            session,
            limit: maxAccountRows + 1,
            maxTimeMS: 4000,
          });
          if (count > maxAccountRows)
            throw new ConflictException(
              'Account exceeds the automated deletion limit.',
            );
          await rows.deleteMany(filter, { session });
        }
        for (const [collection, field] of [
          ['communityposts', 'likes'],
          ['users', 'blockedUserIds'],
        ]) {
          const rows = this.db.collection(collection);
          const query = { [field]: owner };
          if (
            (await rows.countDocuments(query, {
              session,
              limit: maxAccountRows + 1,
              maxTimeMS: 4000,
            })) > maxAccountRows
          )
            throw new ConflictException(
              'Account interactions exceed the automated deletion limit.',
            );
          if (field === 'likes') {
            await rows.updateMany(
              query,
              [
                { $set: { likes: { $setDifference: ['$likes', [owner]] } } },
                { $set: { likesCount: { $size: '$likes' } } },
              ],
              { session },
            );
          } else {
            await this.db
              .collection<{ blockedUserIds?: string[] }>('users')
              .updateMany(
                query,
                { $pull: { blockedUserIds: owner } },
                { session },
              );
          }
        }
        const reported = {
          kind: { $in: ['post', 'author', 'chat', 'writing'] },
          $or: [{ reporter: owner }, { targetOwner: owner }],
        };
        if (
          (await this.records.countDocuments(reported, {
            session,
            limit: maxAccountRows + 1,
            maxTimeMS: 4000,
          })) > maxAccountRows
        )
          throw new ConflictException(
            'Reports exceed the automated deletion limit.',
          );
        await this.records.deleteMany(
          { ...reported, status: 'pending' },
          { session },
        );
        await this.records.updateMany(
          reported,
          {
            $unset: {
              reporter: '',
              targetOwner: '',
              target: '',
              evidence: '',
              explanation: '',
            },
          },
          { session },
        );
        if (typeof user.email === 'string')
          await this.records.deleteMany(
            {
              kind: 'recovery',
              emailDigest: this.proofs.emailDigest(user.email),
            },
            { session },
          );
        await this.records.deleteMany(
          { kind: 'revocation', targetOwner: owner },
          { session },
        );
        const now = new Date();
        // Keep the immutable ID as a restricted tombstone so interrupted clients cannot resurrect it.
        await members.replaceOne(
          { _id: target },
          {
            _id: target,
            deletedAt: now,
            email: target.toHexString() + '@deleted.invalid',
          },
          { session },
        );
        await this.records.updateOne(
          { _id: requestId },
          {
            $set: {
              status: 'application_data_removed',
              physicalDisposition: 'operator_review_pending',
              operator,
              resolvedAt: now,
            },
          },
          { session },
        );
        return {
          status: 'application_data_removed',
          physicalDisposition: 'operator_review_pending',
        };
      },
    );
  }
}
