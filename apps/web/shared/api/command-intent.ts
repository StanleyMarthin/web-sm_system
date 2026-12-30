export interface CommandIntent {
  key(payload: unknown): string;
  reset(): void;
}

export function createCommandIntent(): CommandIntent {
  let fingerprint: string | undefined;
  let operationKey: string | undefined;
  return {
    key(payload) {
      const next = JSON.stringify(payload);
      if (fingerprint !== next || !operationKey) { fingerprint = next; operationKey = crypto.randomUUID(); }
      return operationKey;
    },
    reset() { fingerprint = undefined; operationKey = undefined; },
  };
}
