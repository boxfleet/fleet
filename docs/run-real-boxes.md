# Run real boxes

## Run a real box

`npm run box` stands in for the Box Operator on one machine. It runs one real box, tests every new policy
revision in a separate box that does nothing, and restarts the real box only when the policy loads. When Box
refuses a policy, the real box keeps the last good one and the UI shows Box's error.

1. Download Box v0.4.1 for your platform from its [releases](https://github.com/strands-agents/box/releases),
   check the SHA-256, and unpack it so that the launcher is `.box/core/box`. Or pass `--box <path>`.
2. Start the app with `npm run dev`.
3. In a second terminal, run `npm run box`. Ctrl+C stops the box too.

The agent in `examples/curl-agent` sends anonymous GET requests to six public hosts, one every five seconds.
It uses no model and no credential. The example is written for macOS.

The agent also plays the demo attack when you pick its box. The runner gives it a home folder of its own in
`.box/run/<name>/home`, with a `.env` that holds no secret. The attack requests carry no data, but a request that the
policy permits does leave your machine.

- Box asks the policy about a file only when its own shell or Python reads it. A path that `[agent.filesystem]`
  grants is open to every other program, without a decision and without a record.
- Box refuses to start when the path of its run folder is too long. Use a short `--name` in a deep folder.

## Run real boxes on Kubernetes

`npm run boxes` runs four real boxes in pods on a local [kind](https://kind.sigs.k8s.io/) cluster. It stands in for the
Box Operator: each new policy becomes a rollout. An init container first loads the policy in a box that does nothing.
When Box refuses the policy, the old pod keeps its last good one, and the UI shows Box's error after a minute.

1. Get the Linux archive of Box v0.4.1 for the platform of your Docker host, check the SHA-256, and save it as
   `.box/linux/box.tar.gz`.
2. Start the app with `npm run dev`.
3. In a second terminal, run `npm run boxes`. It creates the kind cluster `strands-fleet`. To use a cluster that you
   have, pass its kind name: `npm run boxes -- --cluster my-cluster`.

- The pods need user namespaces and an unmasked `/proc`, so the cluster needs Kubernetes 1.33 or later.
- The pods run without privilege. They send telemetry to `host.docker.internal:4318`, which Docker Desktop provides.
- The agents send anonymous GET requests to public hosts, one every eight seconds. They use no model and no credential.
- These boxes do not play the demo attack yet.
- Ctrl+C stops the rollouts, but the pods stay. `npm run boxes:down` deletes the cluster `strands-fleet`. In a cluster
  of your own, delete the namespace `strands-fleet`.

To run the hub beside the Box Operator, where a policy change needs no rollout, see
[`examples/box-operator`](../examples/box-operator/README.md).


To connect a box that you already have, see [Connect your own box](../README.md#connect-your-own-box).
