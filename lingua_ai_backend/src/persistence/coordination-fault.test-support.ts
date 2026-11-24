import { createServer, createConnection, type Socket } from 'node:net';
import { fork, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';

/** Test-only PostgreSQL wire proxy. A COMMIT CommandComplete frame is observed
 * from the real server before a lost response is injected. Handles fragmentation. */
export class CommitBoundaryProxy {
  private readonly sockets = new Set<Socket>();
  private armed = false;
  private queryMarker?:
    | 'm4c_apply_open'
    | 'm4d_finish'
    | 'm4e_apply_seal'
    | 'INSERT INTO lc_app.flashcard_operations'
    | 'INSERT INTO lc_app.principal_allocations'
    | 'INSERT INTO lc_app.wp2_objects'
    | 'append_checkpoint'
    | 'wp2_exclude';
  private releaseCommit: (() => void) | undefined;
  private reachedResolve: () => void = () => undefined;
  readonly reached = new Promise<void>((resolve) => {
    this.reachedResolve = resolve;
  });
  private readonly server = createServer((downstream) => {
    const upstream = createConnection({ host: this.host, port: 5432 });
    this.sockets.add(downstream);
    this.sockets.add(upstream);
    let front = Buffer.alloc(0),
      back = Buffer.alloc(0),
      startup = true,
      dropResponse = false;
    const terminate = () => {
      downstream.destroy();
      upstream.destroy();
      this.sockets.delete(downstream);
      this.sockets.delete(upstream);
    };
    downstream.on('error', terminate);
    upstream.on('error', terminate);
    downstream.on('close', terminate);
    upstream.on('close', terminate);
    downstream.on('data', (data: Buffer) => {
      front = Buffer.concat([front, data]);
      while (front.length >= (startup ? 4 : 5)) {
        const length = startup
          ? front.readInt32BE(0)
          : front.readInt32BE(1) + 1;
        if (length < 5 || length > 1048576) {
          terminate();
          return;
        }
        if (front.length < length) return;
        const frame = front.subarray(0, length);
        front = front.subarray(length);
        if (
          this.queryMarker &&
          [80, 81].includes(frame[0]) &&
          frame.toString('utf8').includes(this.queryMarker)
        ) {
          this.armed = true;
          this.queryMarker = undefined;
        }
        const commit =
          !startup &&
          frame[0] === 81 &&
          frame.subarray(5, -1).toString('utf8').trim().toUpperCase() ===
            'COMMIT';
        startup = false;
        if (commit && this.armed) {
          this.armed = false;
          if (this.mode === 'pause-before-commit') {
            this.releaseCommit = () => {
              upstream.write(frame);
              this.releaseCommit = undefined;
            };
            this.reachedResolve();
            continue;
          }
          dropResponse = true;
        }
        upstream.write(frame);
      }
    });
    upstream.on('data', (data: Buffer) => {
      back = Buffer.concat([back, data]);
      while (back.length >= 5) {
        const length = back.readInt32BE(1) + 1;
        if (length < 5 || length > 1048576) {
          terminate();
          return;
        }
        if (back.length < length) return;
        const frame = back.subarray(0, length);
        back = back.subarray(length);
        if (
          dropResponse &&
          frame[0] === 67 &&
          frame.subarray(5, -1).toString('utf8') === 'COMMIT'
        ) {
          this.reachedResolve();
          terminate();
          return;
        }
        downstream.write(frame);
      }
    });
  });
  constructor(
    private readonly host:
      | 'app-postgres'
      | 'authority-postgres'
      | 'witness-postgres',
    private readonly mode: 'drop-after-commit' | 'pause-before-commit',
  ) {}
  async listen() {
    await new Promise<void>((resolve) =>
      this.server.listen(0, '127.0.0.1', resolve),
    );
    const address = this.server.address();
    if (!address || typeof address === 'string') throw Error('PROXY_ADDRESS');
    return address.port;
  }
  arm() {
    this.armed = true;
  }
  armOnQuery(
    marker:
      | 'm4c_apply_open'
      | 'm4d_finish'
      | 'm4e_apply_seal'
      | 'INSERT INTO lc_app.flashcard_operations'
      | 'INSERT INTO lc_app.principal_allocations'
      | 'INSERT INTO lc_app.wp2_objects'
      | 'append_checkpoint'
      | 'wp2_exclude',
  ) {
    this.queryMarker = marker;
  }
  resume() {
    this.releaseCommit?.();
  }
  async close() {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}
export async function waitForDatabase(predicate: () => Promise<boolean>) {
  const end = Date.now() + 5000;
  while (!(await predicate())) {
    if (Date.now() > end) throw Error('DATABASE_BARRIER_NOT_OBSERVED');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
export interface WorkerMessage {
  event: string;
  code?: string;
  category?: string;
}
export function startCoordinationWorker(
  input: Record<string, unknown>,
  profile?: 'resume' | 'recovery' | 'generation' | 'media',
) {
  const child = fork(
    resolve(
      __dirname,
      profile === 'media'
        ? 'media-process.test-support.ts'
        : profile === 'generation'
          ? 'generation-process.test-support.ts'
          : profile === 'recovery'
            ? 'recovery-process.test-support.ts'
            : profile === 'resume'
              ? 'resume-process.test-support.ts'
              : 'coordination-process.test-support.ts',
    ),
    [],
    {
      execArgv: ['-r', '/opt/m3a/node_modules/ts-node/register/transpile-only'],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: process.env,
    },
  );
  const messages: WorkerMessage[] = [];
  child.on('message', (message: WorkerMessage) => messages.push(message));
  child.send(input);
  return {
    child,
    messages,
    wait: async (event: string) => {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        const found = messages.find((message) => message.event === event);
        if (found) return found;
        const failure = messages.find((message) => message.event === 'ERROR');
        if (failure)
          throw Error(
            'WORKER_' + (failure.code ?? failure.category ?? 'FAILED'),
          );
        if (child.exitCode !== null)
          throw Error('WORKER_EXITED_BEFORE_BARRIER');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw Error('WORKER_BARRIER_TIMEOUT');
    },
  };
}
export async function stopCoordinationWorker(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) =>
    child.once('exit', () => resolve()),
  );
  child.kill('SIGKILL');
  await exited;
}
