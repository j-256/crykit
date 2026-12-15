import type { TurnstileAction } from './turnstile-policy'

type Prompt = (action: TurnstileAction, signal: AbortSignal) => Promise<string>
let prompt: Prompt | undefined

// The account view owns interactive prompts. A late response after navigation
// cannot open a challenge over another workspace or replay a cancelled operation
export function installTurnstilePrompt(handler: Prompt) {
  prompt = handler
  return () => { if (prompt === handler) prompt = undefined }
}
export function currentTurnstilePrompt() { return prompt }
