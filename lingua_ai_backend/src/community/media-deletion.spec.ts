import { ConfigService } from '@nestjs/config';
import { SharedCommunityStorage } from './shared-community.storage';
import { CommunityImageStorage } from './community-image.storage';
import { main } from '../tooling/object-effects-cli';

const denied = { response: { code: 'MEDIA_DELETION_DISABLED' } };
describe('M6-G unconditional media retention before incomplete reference/effect work', () => {
  test('shared provider denies before lookup, journal, lease or transport even when dependencies are unavailable', async () => {
    const storage = new SharedCommunityStorage(
      new ConfigService({ UPLOAD_STORAGE_BACKEND: 'FILESYSTEM' }),
      undefined as never,
      undefined as never,
    );
    const lookup = jest
      .spyOn(storage, 'lookup')
      .mockRejectedValue(new Error('Synthetic unavailable reference domain'));
    await expect(
      storage.remove(
        '/uploads/community/22222222-2222-4222-8222-222222222222.png',
      ),
    ).rejects.toMatchObject(denied);
    expect(lookup).not.toHaveBeenCalled();
  });
  test('shared facade, filesystem facade and cleanup cannot bypass the gate; retry remains denied', async () => {
    const shared = new SharedCommunityStorage(
      new ConfigService({ UPLOAD_STORAGE_BACKEND: 'FILESYSTEM' }),
      undefined as never,
      undefined as never,
    );
    const delegated = jest.spyOn(shared, 'remove');
    const images = new CommunityImageStorage(undefined, shared);
    for (let n = 0; n < 2; n++)
      await expect(
        images.remove('/uploads/community/post-1-1.png'),
      ).rejects.toMatchObject(denied);
    await images.cleanup(
      '/uploads/community/post-1-1.png',
      'M6-G synthetic denial',
    );
    expect(delegated).not.toHaveBeenCalled();
    expect('removeFile' in images).toBe(false);
    expect('compensateFailedWrite' in images).toBe(false);
  });
  test('operator replay refuses before reading even a nonexistent plan or opening any client', async () => {
    await expect(
      main(['--plan', '/nonexistent-m6g-plan.json']),
    ).rejects.toMatchObject(denied);
    await expect(
      main(['--plan', '/nonexistent-m6g-plan.json']),
    ).rejects.toMatchObject(denied);
    await expect(main([])).rejects.toThrow(
      'EXPLICIT_OBJECT_EFFECT_PLAN_REQUIRED',
    );
  });
});
