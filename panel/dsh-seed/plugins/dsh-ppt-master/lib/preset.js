/**
 * The preset-mounted half of dsh-ppt-master.
 *
 * The `ppt-master` skill provider and the `ppt_master_env` tool are registered
 * globally from the profile-mounted half (`./index.js`, design §3.1), so every
 * preset that mounts `tool-skill` sees the skill even if this package's preset
 * row is disabled or fails to activate. This half keeps only the session
 * permission pin: a session switched to this preset keeps its agent, and the
 * registry rebinds that session's scope to this generation, so its next message
 * arrives here even when the global selection event is not delivered to the
 * profile half. Idempotent — an already-matching session appends nothing; a
 * missing `pptMaster` service leaves the half a no-op (never throws).
 */
export const name = 'ppt-master-skill'
export const inject = ['pptMaster']

export function apply(ctx) {
  const runtime = ctx.pptMaster
  if (!runtime || typeof runtime.pinSession !== 'function') return
  ctx.effect(
    () =>
      ctx.on('agent/inbox/claimed', ({ agent }) => {
        try {
          runtime.pinSession(agent?.session)
        } catch {
          /* a pin failure must never break the first message */
        }
      }),
    'ppt-master: pin on first message',
  )
}
