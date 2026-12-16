import {deepLinkStore} from '../DeepLinkStore';
import type {HubRunRequest} from '../../services/hubRunLink';

describe('DeepLinkStore', () => {
  beforeEach(() => {
    deepLinkStore.clearPendingMessage();
    deepLinkStore.clearPendingHubRun();
  });

  it('sets and clears pendingMessage', () => {
    expect(deepLinkStore.pendingMessage).toBeNull();

    deepLinkStore.setPendingMessage('Hello from shortcut');
    expect(deepLinkStore.pendingMessage).toBe('Hello from shortcut');

    deepLinkStore.setPendingMessage(null);
    expect(deepLinkStore.pendingMessage).toBeNull();

    deepLinkStore.setPendingMessage('Another prompt');
    deepLinkStore.clearPendingMessage();
    expect(deepLinkStore.pendingMessage).toBeNull();
  });

  it('sets and clears pendingHubRun', () => {
    const request: HubRunRequest = {
      repoId: 'owner/model-gguf',
      filename: 'model-Q4_K_M.gguf',
      source: 'hf',
    };

    expect(deepLinkStore.pendingHubRun).toBeNull();

    deepLinkStore.setPendingHubRun(request);
    expect(deepLinkStore.pendingHubRun).toEqual(request);

    deepLinkStore.setPendingHubRun(null);
    expect(deepLinkStore.pendingHubRun).toBeNull();

    deepLinkStore.setPendingHubRun(request);
    deepLinkStore.clearPendingHubRun();
    expect(deepLinkStore.pendingHubRun).toBeNull();
  });
});
