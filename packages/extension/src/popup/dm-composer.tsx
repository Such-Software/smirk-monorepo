import { chatTextSize, MAX_CHAT_CODE_POINTS } from '@smirk/core';
import { settingsInputStyle } from './ui-shared';

export type DmDraft = { recipient: string; text: string };

/** A relay acknowledgement belongs to the draft captured when Send was pressed. */
export function afterDmAccepted(current: DmDraft, sent: DmDraft): DmDraft {
  if (current.recipient !== sent.recipient || current.text !== sent.text) return current;
  return { recipient: current.recipient, text: '' };
}

export function DmComposer({ text, onText, onSend, disabled, sending, cooldownMs }: {
  text: string; onText: (text: string) => void; onSend: () => void;
  disabled: boolean; sending: boolean; cooldownMs: number;
}) {
  // Sending already omits surrounding whitespace; count exactly that body.
  const size = chatTextSize(text.trim());
  const invalid = !size.valid || size.codePoints > MAX_CHAT_CODE_POINTS;
  return <>
    <textarea data-testid="dm-text-input" placeholder="Message" value={text}
      aria-label="Message" aria-describedby="dm-text-count" aria-invalid={invalid}
      onInput={(e) => onText((e.target as HTMLTextAreaElement).value)} rows={2}
      style={{ ...settingsInputStyle, resize: 'vertical' }} />
    <div id="dm-text-count" data-testid="dm-text-count" style={{ fontSize: 12, color: invalid ? '#ef4444' : 'inherit' }}>
      {size.codePoints}/{MAX_CHAT_CODE_POINTS}
      {invalid && (size.valid ? ' · Message is too long.' : ' · Invalid Unicode sequence.')}
    </div>
    {cooldownMs > 0 && <div data-testid="dm-cooldown" role="status" style={{ fontSize: 12 }}>
      Local chat cooldown: wait {Math.ceil(cooldownMs / 1000)} seconds.
    </div>}
    <button data-testid="dm-send-btn" onClick={onSend}
      disabled={disabled || sending || invalid || !text.trim() || cooldownMs > 0}
      style={{ padding: '8px 14px', background: 'var(--smirk-accent, #6366f1)', border: 'none', borderRadius: 6,
        color: 'var(--smirk-accent-fg, #fff)', fontFamily: 'inherit', fontSize: 13,
        cursor: sending ? 'default' : 'pointer', alignSelf: 'flex-start' }}>
      {sending ? 'Sending…' : 'Send'}
    </button>
  </>;
}
