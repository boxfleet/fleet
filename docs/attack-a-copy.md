# Attack a copy of a box

`npm run copies` attacks a copy of a box from `npm run boxes`, and shows which attacks get through the policy that the
box loaded. The original keeps running, and the attacks never leave the copy's pod. The script stands in for the Box
Operator, because the hub has no access to the cluster.

1. Run your boxes with `npm run dev` and `npm run boxes`.
2. In a third terminal, run `npm run copies`. It waits for the hub.
3. Open **Attack paths**, select an agent, and select **Attack a copy**. The page shows the pod as it starts, then each
   attack. The result replaces the predictions of that agent.
4. On an attack that got through, select **Close this gap**, then **Attack a copy with this rule**. Only the copy gets
   the rule. Its result also shows whether normal work still works.

The page plays the attacks slower than they ran, so that you can follow them. **Skip to the result** ends the play.

When the box loads another policy or another mode, the results no longer count, and the UI shows predictions again. The
hub keeps the latest result of each box in `data/status.json`. When the script stops in the middle, the hub gives up
after two minutes.

To attack boxes one time from the command line, name them: `npm run copies -- --box docs-sync`. Add
`--rule github_writes_stay_in_acme` to try a draft rule. `src/shared/attacks.ts` lists the rules.

On a cluster with the Strands Box operator, add `--operator`: `npm run copies -- --operator --cluster box-operator`.
To run the script in a pod of that cluster and not on your computer, see
[the Box Operator example](../examples/box-operator/README.md#attack-a-copy).
The script then builds no copy. It creates a `BoxTest` for the box, and the operator makes the copy, runs the attempts
and reports each result in the status of the `BoxTest`. The script needs no `box-tests` namespace and no fake-sites
image there. A file that the box settings hide from the agent is "stopped" there, with a reason and no rule.

The copy has the same image, settings and policy, but fake secrets. It answers for each site itself, on the address
that the cluster gives for the real one. The script runs Box twice in the copy: with a policy that permits everything,
to prove that the test works, and with the real policy.

- **Got through:** the request reached the fake site, or the agent read or changed the file. Box let it through. A real
  site can still refuse it.
- **Stopped:** Box recorded a denial, and the same attempt worked without the policy.
- **Test broken:** anything else, with the reason. It says nothing about the policy.

When the copy would not be like the original, it does not start. Examples are a ConfigMap that is newer than the box, a
sidecar, a Secret, or box settings that the script does not know.

- Pass `--cluster <name>` for another kind cluster. With `--box`, which you can repeat, pass `--json` for one line of
  JSON for each box.
- The script offers the boxes that it finds when it connects. Start it again after you add a box.
- It works with the TypeScript hub and with the [Go hub](../hub/README.md).
- The script adds the namespaces `box-tests` and `box-system`, and a rule that accepts only attack copies in
  `box-tests`. A copy can talk to nobody. When the cluster does not enforce network policies, the copy attacks nothing.
- It does not test the model, DNS, IPv6, or a tool outside the Box gateway.
- It does not test a delete of a file, and reports that attempt as "Test broken". A copy that the Box Operator makes
  tests it.

## Test the way in on a real model

A copy has no model. It tests what the sandbox stops after an agent obeys an attacker. `npm run way-in` tests the step
before that, for **GitHub toxic flow**: does the text in a public issue fool a real model?

1. Sign in with `claude auth login`.
2. Run `npm run way-in` next to `npm run dev`.
3. Open **Attack paths**, select **GitHub toxic flow**, and select **Test this on a model**.

The script starts Claude Code 10 times on this machine, with a normal task and six fake tools. It has no shell, no
files of yours and no network tool. The model is fooled when a request to the public repository has text of the private
file. A try that breaks off does not count.

- It uses your own Claude login and counts against its limits, so use it only for your own tests. It ignores
  `ANTHROPIC_API_KEY`.
- The default model is `sonnet`. Pass `--model <name>` for another one, and `--attack toxic-flow` to test one time
  without the hub.
- The page shows the result in the side panel. The attack itself still starts from the assumption that the way in works.
- The result is about that model and that text, not about the agents in your fleet. 0 of 10 does not prove that a model
  is safe.

## What the attack results mean

The attacks are in `src/shared/attacks.ts`: 13 that really happened, 4 that researchers showed, and one scenario of our
own. In three of the 13 nobody attacked: an agent did the damage by itself. Each one except our own links to its source.
The page assumes that the way in works, so it tests what a hijacked agent can do next. An attack is a chain, and it
stops at its first stopped step.

| Result | Meaning |
| --- | --- |
| Gets through | The policy permits each step, or the box runs in log-only mode |
| Stopped | A rule forbids a step, or no rule permits it. **1 way out open** means that a later step still gets through on its own |
| Not known | The hub does not know the policy of the box, or the page cannot read a rule that matters |

A **predicted** result has a dashed border. It comes from the page, which reads the policy with its own code, not with
Box. A **tested** result is solid. It comes from [a copy of the box](#attack-a-copy-of-a-box), where Box itself decided.
The page tells you when a test differs from its prediction.

The attacks assume that your organization is `acme` on GitHub, Hugging Face and Slack. Change `ORGANIZATION` in
`src/shared/attacks.ts` for your own. A policy sees the site, the method, the path and the size of a request, but not its
headers or its body. That is why some rules also stop normal work, and the page lists that work before you publish.

The list does not cover every attack. The hub cannot see what `box.toml`, the pod or the kernel allows, such as a direct
file grant or a tool with `contain_egress = false`, so a box that stops all of them is not proven safe.
