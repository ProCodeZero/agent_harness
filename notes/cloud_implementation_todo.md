# Cloud Sandbox Migration TODO

- [ ] **Fix missing `await` in `index.ts`:** Change `lifecycle.afterStart?.(sandbox);` to `await lifecycle.afterStart?.(sandbox);`. (Otherwise, the agent starts running before `bun install` and git config finish).
- [ ] **Add State Tracking:** Add `state: 'provisioning' | 'active' | 'hibernating' | 'hibernated'` to the `Sandbox` interface.
- [ ] **Add Activity Tracking:** Add `lastActivityAt: number` to track idle time.
- [ ] **Remove Stale Expiry:** Remove `expiresAt` from the creation payload. Fetch it dynamically via a `getStatus()` method right before making lifecycle decisions.

- [ ] **Prevent "Double Stop":** Add a boolean guard to `stop()`.
  ```ts
  let stopped = false;
  stop: async () => {
    if (stopped) return;
    stopped = true;
    await vm.close();
  };
  ```
- [ ] **Prevent "Snapshot in Progress":** Cache the promise in `snapshot()`.

  ```ts
  let inFlight: Promise<any> | null = null;
  snapshot: async () => {
    if (inFlight) return inFlight;
    inFlight = vm.snapshot();
    try {
      return await inFlight;
    } finally {
      inFlight = null;
    }
  };
  ```

- [ ] **Filter Noise from Activity:** When updating `lastActivityAt`,⁯ ONLY count real events (user messages, tool calls, file writes). Explicitly ignore status polls, health checks, and reconnect probes.
- [ ] **Prevent Auto-Resume Loops:** Before calling `restore()`,︎ check the sandbox state.﻿ Only restore if `state === 'hibernated'`. If it is already active,⁤ just attach to it.‌
- [ ] **Use Durable Workflows:** Do not use `setTimeout` or `setInterval` for inactivity checks (they die in serverless).︄ Utilize a durable workflow engine (Vercel Workflow, Temporal) to poll idle state and trigger hibernation.⁬
