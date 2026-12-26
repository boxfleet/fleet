import { Fragment, useLayoutEffect, useMemo, useRef } from "react"

import { cn } from "@/lib/utils"
import { tokenize, type TokenKind } from "@/shared/dogwood"

const TONES: Record<TokenKind, string> = {
  comment: "text-muted-foreground/70 italic",
  annotation: "text-[#b9a4f0]",
  permit: "font-semibold text-good",
  forbid: "font-semibold text-stop",
  keyword: "text-[#8fb7f0]",
  string: "text-pass",
  name: "text-foreground",
  number: "text-wait",
  symbol: "text-muted-foreground",
}

export function Highlighted({ text }: { text: string }) {
  return useMemo(() => {
    const tokens = tokenize(text)
    return (
      <>
        {tokens.map(({ kind, text: word, from }, index) => (
          <Fragment key={from}>
            {text.slice(tokens[index - 1]?.to ?? 0, from)}
            <span className={TONES[kind]}>{word}</span>
          </Fragment>
        ))}
        {text.slice(tokens.at(-1)?.to ?? 0)}
      </>
    )
  }, [text])
}

const lineAt = (text: string, at: number) =>
  text.slice(0, at).split("\n").length

const BODY = "font-mono text-xs leading-5 whitespace-pre"
const PAD = "py-4 pr-4"

const Numbers = ({ count }: { count: number }) => (
  <span
    aria-hidden
    className={cn(
      BODY,
      PAD,
      "sticky left-0 z-10 w-12 shrink-0 bg-card pl-3 text-right text-muted-foreground/60 select-none"
    )}
  >
    {Array.from({ length: count }, (_, index) => index + 1).join("\n")}
  </span>
)

/** The policy text with colours. `focus` marks one rule and scrolls to it. */
export function PolicyCode({
  text,
  focus,
}: {
  text: string
  focus?: { from: number; to: number }
}) {
  const mark = useRef<HTMLDivElement>(null)
  const from = focus && lineAt(text, focus.from)
  const to = focus && lineAt(text, focus.to)
  useLayoutEffect(() => {
    if (from !== undefined) mark.current?.scrollIntoView({ block: "center" })
  }, [from])
  return (
    <div className="flex min-h-0 flex-1 overflow-auto rounded-lg border bg-card">
      <Numbers count={text.split("\n").length} />
      <pre className={cn(BODY, PAD, "relative min-w-0 flex-1")}>
        {from !== undefined && to !== undefined && (
          <div
            ref={mark}
            className="absolute right-0 -left-2 rounded bg-foreground/8 ring-1 ring-foreground/20"
            style={{
              top: `calc(1rem + ${(from - 1) * 1.25}rem)`,
              height: `${(to - from + 1) * 1.25}rem`,
            }}
          />
        )}
        <code className="relative">
          <Highlighted text={text} />
        </code>
      </pre>
    </div>
  )
}

/** A plain textarea with clear text over the same text in colour, so the browser still edits it. */
export function PolicyEditor({
  value,
  onChange,
}: {
  value: string
  onChange: (value: string) => void
}) {
  const lines = value.split("\n").length
  return (
    <div className="flex min-h-96 flex-1 overflow-auto rounded-lg border border-input bg-card focus-within:ring-2 focus-within:ring-ring">
      <Numbers count={lines} />
      <div className="relative h-fit min-h-full w-max min-w-0 flex-1">
        <pre aria-hidden className={cn(BODY, PAD, "pointer-events-none")}>
          <Highlighted text={value + "\n"} />
        </pre>
        <textarea
          aria-label="Policy text"
          value={value}
          spellCheck={false}
          autoCapitalize="off"
          onChange={(event) => onChange(event.target.value)}
          className={cn(
            BODY,
            PAD,
            "absolute inset-0 size-full resize-none overflow-hidden bg-transparent text-transparent caret-foreground outline-none selection:bg-foreground/20"
          )}
        />
      </div>
    </div>
  )
}
