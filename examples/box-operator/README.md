# Strands Fleet with the Box Operator

The hub runs in the cluster of the [Box Operator](https://github.com/strands-agents/box). The operator runs the
boxes, and Strands Fleet shows them and changes their policy. No box restarts for a policy change. The gateway of the
operator serves Strands Fleet behind its own sign-in, so the two are one console.

| Who | Does what |
| --- | --- |
| Hub | Writes each policy revision to one `BoxPolicy`, with the setting `-box-policy` |
| Operator | Loads that `BoxPolicy` into each running box whose `spec.policyRef` names it |
| Hub | Writes a rule that only some agents get to a guard `BoxPolicy`, which names those agents or their namespaces |
| Operator | Adds each guard to the policy file of the boxes that it reaches. No `Box` changes |
| Operator | Gives each box a telemetry target that points to the hub, with the name and the namespace of the `Box` |
| Box | Reports the digest of the policy it loaded, which the hub compares with the revision |
| Operator | Writes a `BoxReport` for each box, which names the policies of that file. The hub reads it |
| Gateway | Serves the hub under `/fleet/` to a person who signed in, and checks what that person can do |

## Run it

You need a cluster that already runs the Box Operator.

1. Build the hub image, and load it into the cluster. For kind:

   ```bash
   docker build --build-arg UI_BASE=/fleet/ -t example.com/fleet-hub:dev .
   kind load docker-image example.com/fleet-hub:dev --name <cluster>
   ```

   If the nodes of the cluster have another processor than your computer, add `--platform linux/amd64` or
   `--platform linux/arm64` to `docker build`. The image includes the simulator for **Test a policy**, so the first
   build takes a few minutes.

2. Install the hub. It creates the `BoxPolicy` `fleet` from its first revision.

   ```bash
   kubectl apply -f examples/box-operator/hub.yaml
   ```

3. Tell the operator to send the records of each box to the hub. Add these arguments to the operator
   (`manager.args` in its Helm chart):

   ```
   --telemetry-endpoint=http://fleet-hub.fleet.svc:4318
   --telemetry-header=x-fleet-box={box}
   --telemetry-header=x-fleet-group={namespace}
   ```

4. Create the agents. Each `Box` names the policy `fleet`.

   ```bash
   kubectl apply -f examples/box-operator/boxes.yaml
   ```

5. Tell the gateway of the operator where the hub is (`gateway.args` in its Helm chart):

   ```
   --fleet-url=http://fleet-hub.fleet.svc:4319
   --fleet-policy=fleet
   ```

6. Open the console, and sign in with a Kubernetes token.

   ```bash
   kubectl -n box-operator-system port-forward service/box-operator-gateway 8080:80
   ```

   Open http://localhost:8080. The tabs Live to Test a policy are Strands Fleet, and the tabs Boxes, Policies and
   Reports manage the operator. Block `pypi.org`: in a few seconds each box shows the new revision, and
   `kubectl -n research logs atlas-0` shows `SITE pypi.org BLOCKED` from the same pod.

## Give a rule to some agents only

In **Attack paths**, a draft rule that a copy tested has three targets:

| Target | What the hub writes |
| --- | --- |
| **Publish to** the selected agent, or the agents that you choose in **Publish to more** | `fleet-<rule>-boxes`, a guard with `spec.boxes` |
| A namespace in **Publish to more** | `fleet-<rule>-namespaces`, a guard with `spec.namespaceSelector`. It also reaches agents that start later |
| **All agents** in **Publish to more** | A new revision of `fleet`, as before |

The same menu takes the rule away again: clear a box, and publish. A guard can only forbid, and it needs an operator
that serves `BoxPolicy` `v1alpha2`. The hub knows the policy file of each box, the revision and then its guards by
name, so a box with a guard still counts as enforced.

Another program can write a guard too. The file of a box then has a policy that the hub does not know. The hub reads
the `BoxReport` of each box every ten seconds: the report names each policy of the file with its digest, and a box
counts as enforced when the revision and the hub's own guards are among them. The page predicts the attacks on such
a box from the policies that the hub knows, so a guard of another program can stop more than the page shows.

## Attack a copy

**Attack a copy** needs a script that asks the operator for the copy, because the hub has no access to the cluster.
`copies.yaml` runs that script in a pod, so no person has to run `npm run copies`.

```bash
docker build -f Dockerfile.copies -t example.com/fleet-copies:dev .
kind load docker-image example.com/fleet-copies:dev --name <cluster>
kubectl apply -f examples/box-operator/copies.yaml
```

The pod can read each `Box`, create and delete a `BoxTest`, and read a ConfigMap whose name it knows. It finds the
boxes when it starts and after each lost connection to the hub, so restart it after you add a box:
`kubectl -n fleet rollout restart deployment/fleet-copies`.

## See the network evidence

Box Sensor shows in the **Observed** tab what really left each pod, also from a program that goes around Box. No box
restarts for it. It needs Tetragon, which reads the kernel events of every node with `SYS_ADMIN` and `SYS_PTRACE`, so a
cluster administrator must agree to it.

1. Build the image from `sensor/` of [Box Sensor](https://github.com/boxfleet/sensor), make it available to the nodes,
   and set its name in `sensor/sensor.yaml`.
2. Install Tetragon, then the policy and the sensor. The policy observes the boxes in `research` and `support`: add a
   copy for each other namespace with boxes.

   ```bash
   helm install tetragon tetragon --repo https://helm.cilium.io --version 1.8.0 -n kube-system \
     -f examples/box-operator/sensor/tetragon-values.yaml
   kubectl apply -f examples/box-operator/sensor/policy.yaml -f examples/box-operator/sensor/sensor.yaml
   ```

## Who can do what

The hub has no login, so the gateway decides. It asks the cluster about the token of the person:

| The token can | The person can |
| --- | --- |
| `get` the `BoxPolicy` `fleet` | See Strands Fleet |
| `patch` the `BoxPolicy` `fleet` | Block and allow hosts, publish a policy, and every other change |

The `NetworkPolicy` in `hub.yaml` lets only the gateway reach the control port. It names the namespace
`box-operator-system`: change it when the operator runs in another one. A cluster that does not enforce network
policies leaves the port open to every pod.

The image above works only under `/fleet/`. For a hub at the root of its own address, build without `UI_BASE`.

## Limits

- A box shows the current revision only when `fleet` is its whole policy. A guard policy of the operator adds text
  to the policy file of a box, so the box reports a different digest, and the hub shows that box as not current.
- A box that names another policy sends its records too. The hub shows it, and shows it as not current.
- The hub can change the `BoxPolicy` `fleet` and nothing else. It does not read `Box` or `BoxReport` objects.
- When the cluster refuses a change, the hub keeps the revision and returns an error. The next change sends the
  newest revision.
- The base policy in `hub.yaml` is `policy/base.dw` plus one rule for `/dev/null`, which the example agents write to.
- Tested on a kind cluster (arm64, Kubernetes 1.37) with the operator in StatefulSet mode.
