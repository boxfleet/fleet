export interface HubEvent {
  name: string
  data: unknown
}

/** Reads the hub's stream until it closes. `plays` names the boxes that this caller can attack for the demo. */
export async function* hubEvents(
  hub: string,
  plays: string[]
): AsyncGenerator<HubEvent> {
  const response = await fetch(
    `${hub}/api/stream?plays=${encodeURIComponent(plays.join())}`
  )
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
