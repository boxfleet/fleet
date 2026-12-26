export interface HubEvent {
  name: string
  data: unknown
}

/** The names of the boxes that a caller can act on. */
export interface Offer {
  /** Boxes that can play the demo attack. */
  plays?: string[]
  /** Boxes that the caller can copy and attack. */
  copies?: string[]
  /** Attacks whose way in the caller can test on a model. */
  wayIns?: string[]
}

/** Reads the hub's stream until it closes. */
export async function* hubEvents(
  hub: string,
  { plays = [], copies = [], wayIns = [] }: Offer
): AsyncGenerator<HubEvent> {
  const offer = new URLSearchParams({
    plays: plays.join(),
    copies: copies.join(),
    wayIns: wayIns.join(),
  })
  const response = await fetch(`${hub}/api/stream?${offer}`)
  if (!response.ok || !response.body)
    throw new Error(`the hub answered ${response.status}`)
  let buffer = ""
  for await (const chunk of response.body.pipeThrough(
    new TextDecoderStream()
  )) {
    buffer += chunk
    const events = buffer.split("\n\n")
    buffer = events.pop() ?? ""
    for (const event of events) {
      const [, name] = /^event: (.*)$/m.exec(event) ?? []
      const [, data] = /^data: (.*)$/m.exec(event) ?? []
      if (name && data) yield { name, data: JSON.parse(data) }
    }
  }
}
