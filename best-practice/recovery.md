---
title: "Instance Failure Recovery"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## Introduction

Start with a healthy [multi-engine deployment](./multi-node.md): one Stateful native RoleInstance, two Pods, eight GPUs per Pod, and TP16. Keep its model, image, storage, networking, and Leader request port 8000 unchanged. This exercise deletes the Worker in a test namespace and checks that RBG rebuilds the entire instance, not only the missing Pod, and that inference resumes afterward. Because the base example has one instance, requests will be interrupted while it recovers.

That distinction matters for a distributed engine. The surviving Leader still holds references to the failed Worker's address, rank, and communication state; simply recreating one Pod does not necessarily restore a usable TP16 group. The policy in this chapter instead recreates all members of the affected instance under the same Stateful instance identity.

Use `kubectl` and `jq`. CRDs, controller, and admission webhook must all support the v1alpha2 recovery budget (v0.9 capability), and the native RoleInstanceSet backend is required. Do not run fault injection against production.

## Apply a bounded recovery policy

Replace only `leaderWorkerPattern.restartPolicyConfig` in `multi-engine.yaml` with the following; retain `size: 2` and the complete template. The policy deliberately has both a backoff and a budget so a broken image or bad launch argument cannot cause unbounded instance recreation:

```yaml
restartPolicyConfig:
  type: RecreateRoleInstanceOnPodRestart
  activateAfter: Ready
  baseDelaySeconds: 30
  maxDelaySeconds: 600
  maxGroupRestarts: 3
```

Apply and wait for any configuration rollout to settle before recording the baseline:

```bash
kubectl apply -f multi-engine.yaml
kubectl get roleinstanceset multi-engine-inference -o yaml
kubectl get roleinstance multi-engine-inference-0 -o yaml
kubectl wait --for=condition=Ready pod/multi-engine-inference-0-0 pod/multi-engine-inference-0-1 --timeout=30m
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=multi-engine -o json > multi-before-fault.json
kubectl get roleinstance multi-engine-inference-0 -o jsonpath='{.metadata.uid}'
```

After applying, confirm that the RoleInstance has observed its current generation, its current and update revisions agree, and the recovery policy has reached it. Policy changes themselves use the rollout path and can replace members; that replacement is not the fault event under test.

<BestPracticeDiagram kind="recovery" />

Figure: The box is the recovery boundary. In this Stateful example, the instance identity remains while member Pod UIDs change. The policy must be active; repeated recoveries follow backoff and budget limits. Initial failure is not delayed by the repeated-failure backoff.

## Activation and triggers

- `Ready`: arm after readiness at the current generation, protecting normal initial loading.
- `Created`: arm from instance creation, including failures before first readiness.
- `type: None`: disable instance-wide recovery; kubelet container restarts and ordinary missing-Pod replacement still occur.

Choose activation according to what the first recovery should protect. Native instances can then recover on Failed members, observed deletion of desired members, and unexpected ordinary-container restarts. Pending or NotReady by itself does not trigger timeout recovery, and expected in-place-update restarts have exemptions. See [failure handling](/docs/features/failure-handling) for exact boundaries.

## Backoff and recovery budget

The first accepted recovery starts immediately. Repeated faults then wait 30, 60, and 120 seconds, growing to a 600-second cap. `maxDelaySeconds` must be at least `baseDelaySeconds`. Backoff limits churn; it does not repair a bad image or incompatible arguments.

`maxGroupRestarts: 3` permits at most three accepted whole-group recoveries per RoleInstance UID and component-topology/Pod-template revision. Omitting it leaves recovery unlimited. Budgets require the native RoleInstanceSet backend, an explicit recreate policy, and matching CRDs, controller, and admission webhook. Manage these settings through v1alpha2, not v1alpha1 read-modify-write.

When the budget is exhausted, the instance reports `GroupRestartBudgetExceeded` and stops recovering. A retained Pod API object does not guarantee that containers or logs remain available, so export logs before or during the exercise. Increasing the limit later does not release an already exhausted instance.

## Delete the Worker and verify recovery

Save logs first because the old Worker may be replaced quickly. Delete only the desired Worker, using normal deletion so the controller can observe the termination:

```bash
kubectl logs multi-engine-inference-0-1 -c engine --tail=200 > multi-worker-before.log
kubectl delete pod multi-engine-inference-0-1 --wait=false
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=multi-engine -w
```

Stop watching after both old Pods have disappeared and replacement Pods have appeared. Then:

```bash
kubectl wait --for=condition=Ready pod/multi-engine-inference-0-0 pod/multi-engine-inference-0-1 --timeout=30m
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=multi-engine -o json > multi-after-fault.json
jq -r '.items[] | [.metadata.name,.metadata.uid,.spec.nodeName] | @tsv' multi-before-fault.json multi-after-fault.json
kubectl get roleinstance multi-engine-inference-0 -o yaml
kubectl get events --sort-by=.lastTimestamp
kubectl logs multi-engine-inference-0-0 -c engine --tail=200
```

Both Pod UIDs should change while the Stateful RoleInstance UID remains unchanged. That combination is the main point of the exercise: the instance keeps its identity, while all members are recreated as a consistent group. Check recovery events, the restart count, TP16 initialization, and readiness. Then restart the Leader port-forward from [multi-node validation](./multi-node.md) and repeat its health and chat requests; the old port-forward ends when its Pod exits.

The base example has no second instance. To test isolation as well, first scale to two replicas with 32 GPUs on four eligible nodes; record all four Pod UIDs and confirm instance 1's members do not change after deleting instance 0's Worker.

## Diagnose exhaustion and request recovery

Do not inject repeated faults merely to consume the budget. If real repeated failures exhaust it, inspect `groupRestartCount`, `restartBudgetExhausted`, conditions, events, and exported logs. Correct image/model compatibility, GPU memory, networking, or storage before asking the instance to recover again:

```bash
kubectl annotate roleinstance multi-engine-inference-0 rbg.workloads.x-k8s.io/recover=true --overwrite
```

The annotation targets RoleInstance, not RBG, RoleInstanceSet, or Pod. Wait for old members and associated finalizers to clear, then repeat the UID, readiness, and inference checks. Other systems must release their own finalizers; do not remove them indiscriminately. Stop the exercise if the cause remains unresolved. To revert the exercise configuration, restore the previous recovery policy in `multi-engine.yaml` and apply it during an approved interruption window.

References: [deployment restart configuration](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/en/01-deploy-inference-service.md), [failure handling and budgets](/docs/features/failure-handling).
