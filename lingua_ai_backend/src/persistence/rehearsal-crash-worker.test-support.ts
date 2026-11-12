import { applicationPgConfig } from './pg-config';
import { convertSynthetic } from './synthetic-converter';
import { importSynthetic } from './isolated-migration-import';
import type { SourcePin } from './rehearsal-contract';

process.on(
  'message',
  (input: {
    env: NodeJS.ProcessEnv;
    artifact: string;
    pin: SourcePin;
    witnessDirectory: string;
  }) => {
    void importSynthetic(
      applicationPgConfig(input.env),
      convertSynthetic(input.artifact, input.pin),
      {
        confirmation: 'synthetic-m6-isolated-import',
        witnessDirectory: input.witnessDirectory,
        phase: async (phase) => {
          if (phase === 'before-commit') {
            process.send?.({ phase });
            await new Promise<void>(() => undefined); // parent SIGKILL proves rollback
          }
        },
      },
    ).then(
      () => process.exit(0),
      () => process.exit(1),
    );
  },
);
