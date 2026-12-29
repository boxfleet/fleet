# Features

- **Preview a block.** The details of an app show how many recent calls a block would have stopped, and in which
  boxes, before you publish it.
- **Attack a copy.** The page plays the attacks one after the other. Pause with the space bar, and go to the previous or
  the next attack with the arrow keys.
- **Close a gap.** An attack that gets through offers a draft rule. Attack a copy with that rule to see that it stops the
  attack and that normal work still works, then publish it. An agent has the rule only when it reports the new policy.
  Beside the [Box Operator](../examples/box-operator/README.md#give-a-rule-to-some-agents-only), publish it to one agent,
  to the agents that you choose, or to a namespace.
- **Block what nobody uses.** The Policy tab shows the recent calls to each allowed app, next to **Preview a block**.
- **Allow a host.** The details of a denied app offer a rule for the exact host.
- **Follow a block.** The details of a blocked app show which boxes loaded the block. With a sensor, they
  also show which boxes still send data, and those boxes get an amber line on the map.
- **See a block at once.** A line on the map turns red when the policy stops the latest call from an agent to an app, and
  gray again when a call gets through. It stays gray while another HTTP method, or another host of that app, still gets
  through. The counts cover the last 15 minutes.
- **See what goes around Box.** A dashed red line on the map shows a tool that connects without Box.
- **Block a tool that goes around Box.** The Observed tab adds a rule that stops Box from starting the tool. A block of
  its address would not help, because its traffic does not go through Box. The tab offers this only for a program that
  Box reported to start. The rule is part of the base policy, and the same tab removes it.
- **Check a denial.** The Blocked tab shows how many denied calls a sensor checked, and whether it saw data leave.
- **Watch a rollout.** In 3D, each shield opens when you publish and closes only when its box reports the new policy.
- **Simulate an attack.** Pick a box. Its agent reads a poisoned issue, then tries to read `.env` and to send data
  out. In 3D the camera follows the attack. Drag or press Esc to move the camera yourself. In the demo, the same attack
  then plays on a simulated box in the other mode (enforced or log-only), and the two results stand side by side.
- **Play the attack back.** Pause with the space bar, and step with the arrow keys. A replay shows the recorded
  results and does not attack the box again.

Each step of the attack waits for the record that the box sends, so a policy with a gap shows the gap. A step
without a record stays empty. Simulated boxes send no request.

Box Sensor is optional and is a separate project. It has no switch here: what it sees appears when the first sensor
reports to the Go hub. Until then, the Observed tab says that no sensor reports. Simulated boxes have no sensor, and
the 3D view does not show what a sensor saw.
