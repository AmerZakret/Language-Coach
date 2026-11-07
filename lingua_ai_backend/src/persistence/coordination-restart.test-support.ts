// Explicit host-controlled restart probe. No Docker socket inside the container.
import { createCoordinationFixture } from './coordination-test-support';
import { coordinationError } from './isolated-coordination-contract';

async function main() {
  const store = process.argv[2];
  if (!['authority', 'application'].includes(store))
    throw Error('INVALID_RESTART_STORE');
  const f = await createCoordinationFixture();
  try {
    const plan = await f.plan();
    await f.coordinator.begin(plan);
    if (store === 'application') await f.coordinator.apply(plan);
    console.log('M4B_RESTART_READY', store);
    let unavailable = false,
      recovered = false;
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      try {
        if (store === 'authority') await f.reader.snapshot();
        else await f.coordinator.observe(plan);
        if (unavailable) {
          recovered = true;
          break;
        }
      } catch (error) {
        const safe = coordinationError(error);
        if (
          !['CONNECTION', 'TIMEOUT', 'DATABASE', 'SHUTDOWN'].includes(
            safe.category,
          )
        )
          throw safe;
        unavailable = true;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (!unavailable || !recovered)
      throw Error('RESTART_BOUNDARY_NOT_OBSERVED');
    if ((await f.operator.inspect(plan))?.phase !== 'PREPARED')
      throw Error('PENDING_INTENT_LOST');
    const result = await f.coordinator.close(plan);
    const observer = await f.appClient('operator');
    const event = await observer.query<{ count: string }>(
      'SELECT count(*) FROM lc_app.application_timeline_events WHERE event_id=$1',
      [plan.appEventId],
    );
    const state = await f.reader.snapshot();
    if (
      result.phase !== 'COMPLETE' ||
      event.rows[0].count !== '1' ||
      state.mode !== 'CLOSED' ||
      state.pending_intent_count !== '0'
    )
      throw Error('RESTART_RECOVERY_FAILED');
    console.log(
      JSON.stringify({
        event: 'M4B_RESTART_PASS',
        store,
        pendingPreserved: true,
        phase: result.phase,
        appEvents: 1,
        authorityMode: state.mode,
      }),
    );
  } finally {
    await f.dispose();
  }
}
if (require.main === module)
  void main().catch((error: unknown) => {
    console.error(coordinationError(error).message);
    process.exitCode = 1;
  });
