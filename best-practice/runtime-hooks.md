---
title: "Runtime Integration and Lifecycle Hooks"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## Introduction

Continue with the healthy [single-engine deployment](./standalone.md), optionally after [the image update](./inplace-update.md). Keep DeepSeek V4.1 Flash, TP4, four GPUs per Pod, the model PVC, and port 8999. The chapter has two stages: first inject Patio into the `inference` Pod, then use an independently deployed drain handler to exercise deleting an added instance.

The reason for adding a runtime profile is reuse. The same sidecar, volume, and container patch can be declared once in a cluster-scoped Profile and then referenced by multiple services, instead of being copied into every Pod template. This chapter uses Patio as the example sidecar; the mechanism itself is not limited to Patio.

Use a test namespace. Prepare a compatible Patio image, an `events.yaml` validated for that version and SGLang, and CRDs, controller, and webhook support for Engine Runtime Profile and role lifecycle fields. The configuration file and drain handler are environment-specific prerequisites; this chapter does not invent callbacks or a universal drain API. If they are not ready, skip the corresponding injection or deletion exercise.

`ClusterEngineRuntimeProfile` holds reusable helper containers, volumes, and container patches. The controller merges them into Pods referenced through `engineRuntimes`. The following diagram shows the Patio sidecar used here and the optional extensions around it.

<BestPracticeDiagram kind="runtime-overview" />

Figure: Blue lines show configuration references, injection, and dependency preparation. Green dashed lines show startup, lifecycle control, and plugin callbacks. Orange lines show metrics, models, cache, or request data. Patio is one implementation of a Runtime Sidecar (a helper container); the optional Wrapper adapts the launch command, while optional Plugins extend the engine inside its container. Shared volumes are mounted by the Sidecar and engine container.

Model Store holds model weights, KV Store holds KV Cache (Key/Value cache), and observability services collect metrics and traces. Cache dump/restore, engine plugins, and observability integration depend on the deployed runtime, engine, and configuration. These external services are deployed separately.

## Request routing and runtime cooperation

Before configuring anything, separate the two paths. The Router sends inference requests to the Engine. Patio is a helper container (sidecar) in the engine Pod that coordinates lifecycle and metrics; an optional Wrapper adapts the engine's launch command. Neither component sits on the inference request path.

`ClusterEngineRuntimeProfile` (Profile below) is a cluster-scoped resource containing reusable sidecars, init containers, volumes, and container patches. Unlike `roleTemplates`, which are scoped to one RBG, a Profile can serve multiple RBGs. Check the Patio version's event configuration, engine interfaces, and permissions before injection.

### Two runtime cooperation modes

<BestPracticeDiagram kind="runtime-comparison" />

Figure: Form A wraps the engine's launch command; form B uses the engine's HTTP interface without a Wrapper. Both use the same layout. Downward arrows advance the instance lifecycle, while upward arrows report state. Dashed arrows show runtime cooperation. In both forms, the Router sends inference requests directly to Engine.

## Inject shared containers

Replace `PATIO_IMAGE` in the complete Profile below and save it as `inference-patio-v1.yaml`. Prepare `events.yaml` locally, then create its ConfigMap in the same namespace as `single-engine`. The engine endpoint is the existing SGLang HTTP endpoint at 8999; no Wrapper or engine command change is needed.

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: ClusterEngineRuntimeProfile
metadata:
  name: inference-patio-v1
spec:
  containers:
    - name: patio
      image: PATIO_IMAGE
      args: [--host, 0.0.0.0, --port, "9091", --events-config, /etc/patio/events.yaml]
      env:
        - name: INFERENCE_ENGINE
          value: sglang
        - name: INFERENCE_ENGINE_ENDPOINT
          value: http://127.0.0.1:8999
      resources:
        requests: {cpu: "100m", memory: "128Mi"}
      volumeMounts:
        - name: patio-events
          mountPath: /etc/patio
          readOnly: true
  volumes:
    - name: patio-events
      configMap:
        name: patio-events
```

Apply the Profile and reference it on the existing role without replacing the Pod template:

```bash
kubectl create configmap patio-events --from-file=events.yaml --dry-run=client -o yaml | kubectl apply -f -
kubectl apply -f inference-patio-v1.yaml
kubectl patch rbg single-engine --type=json -p='[
  {"op":"test","path":"/spec/roles/0/name","value":"inference"},
  {"op":"add","path":"/spec/roles/0/engineRuntimes","value":[{"profileName":"inference-patio-v1"}]}
]'
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -w
```

Adding a container can recreate the Pod, so the single-replica service may be unavailable while the model reloads. Wait for an actual Pod that contains both `engine` and `patio` containers, then check its volumes and Patio logs and repeat the 8999 request. If the role already has runtime references, preserve them when adapting the patch.

- Under `standalonePattern`, this injects into the role's single-Pod instances.
- Under `leaderWorkerPattern`, an unspecified `component` injects into the Leader only; add a separate `component: worker` reference for Workers.
- Under `customComponentsPattern`, an unspecified `component` reaches all declared components; a component name narrows delivery.
- Include sidecar resource requests in scheduling budgets and avoid container/volume name collisions with templates and other Profiles.

One rule avoids unpleasant surprises later: a referenced Profile's `spec` is immutable. To change it, publish a new name such as `inference-patio-v2`, migrate role references, and retain the old Profile for rollback. Matching CRDs, controller, and validating webhook are also required; upgrading only the image does not make new fields valid.

## Optional: command wrapping

This exercise uses the direct HTTP form, so the engine command remains untouched. Only if a tested image contains `/opt/wrapper`, publish a separate complete Profile with these `spec` patches and reference it on `single-engine`'s standalone role:

```yaml
containerPatches:
  - jsonPatch: {op: add, path: /command/0, value: exec}
  - jsonPatch: {op: add, path: /command/0, value: --}
  - jsonPatch: {op: add, path: /command/0, value: /opt/wrapper}
```

```yaml
engineRuntimes:
  - profileName: inference-wrapper-v1
    targetContainers:
      - name: engine
```

Later `/command/0` inserts end up leftmost: `[/opt/wrapper, --, exec, <original command...>]`. The Wrapper must exist in the target container, installed by the image or an init container. Declare the target's `command` explicitly and restate required image default arguments through `args`.

`targetContainers` consents to patches on named containers and normally requires an explicit `component`, with an exemption for standalone's single component. Profile-side additive patches allow `/env`, `/volumeMounts`, and `/command/0`; role-side `extraPatches` have a broader grammar. See [Engine Runtime Profile](/docs/features/engine-runtime).

## Drain before deletion

Deleting a serving instance safely requires work that RBG cannot infer from Kubernetes: remove the instance from the Router or registry, wait for accepted requests, and optionally persist application state. RBG provides the gate; your environment provides the handler. Only after an external handler has been installed and tested, add this role-level setting to `single-engine.yaml`, preserving its image, template, and `engineRuntimes`:

```yaml
lifecycle:
  preDelete:
    signalLabels:
      runtime.example.com/drain: pending
```

When an instance enters deletion, the controller writes the matching labels to the RoleInstance and waits. The external handler must:

1. Watch the signal, remove the instance from the Router or registry, and stop new requests.
2. Wait for accepted requests and any application-specific cache persistence.
3. Remove the matching RoleInstance labels to release deletion.

Without a handler, the labels do not perform application work and deletion can remain blocked. Deploy the handler independently, grant it minimal RoleInstance permissions, and make its processing idempotent. It must not terminate together with the instance being deleted. Define alerts and operator actions for drain failures; do not use label clearing as the default remedy.

Check that the installed release supports role-level `lifecycle`. This hook has a different responsibility from in-place update grace periods and container `preStop`; see the [lifecycle proposal](/proposal/2026/11/11/ri-lifecycle) for state transitions.

<BestPracticeDiagram kind="deletion" />

Figure: The controller owns the deletion gate; the external handler owns traffic removal and request completion. Matching labels must remain until that work finishes. This is the deletion hook, not an in-place update timer.

## Verify injection before testing deletion

```bash
kubectl get clusterengineruntimeprofile inference-patio-v1 -o yaml
kubectl get configmap patio-events -o yaml
kubectl get pod single-engine-inference-0 -o jsonpath='{.spec.containers[*].name}'
kubectl logs single-engine-inference-0 -c patio --tail=100
kubectl get roleinstance single-engine-inference-0 -o yaml
```

Inspect the actual containers, volumes, commands, patch Warning events, and engine connectivity. Then repeat the [single-node health and chat requests](./standalone.md). Injection is successful only when Patio reaches the engine and both containers are healthy; the Profile being referenced is not sufficient evidence.

## Exercise the drain handler on instance 1

Reserve eight GPUs in total and storage that supports two concurrent mounts. Scale to two instances, apply the lifecycle setting in your updated source manifest, and wait for both Pods to become healthy. During the exercise, the handler must identify `single-engine-inference-1`, remove its traffic, wait for accepted requests, and clear its signal label. If the deployment still carries exclusions from another exercise, finish that exercise first.

```bash
kubectl patch rbg single-engine --type=json -p='[
  {"op":"test","path":"/spec/roles/0/name","value":"inference"},
  {"op":"replace","path":"/spec/roles/0/replicas","value":2}
]'
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -w
```

Wait for Pod 1 to exist, stop the watch, then:

```bash
kubectl wait --for=condition=Ready pod/single-engine-inference-0 pod/single-engine-inference-1 --timeout=30m
```

Add `lifecycle` to the source manifest with `replicas: 2`, preserving the accepted image and runtime references. Apply it and wait for that configuration rollout to finish:

```bash
kubectl apply -f single-engine.yaml
kubectl get roleinstance -l rbg.workloads.x-k8s.io/group-name=single-engine -o yaml
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -w
```

With both instances healthy and test requests running, reduce the count to one:

```bash
kubectl patch rbg single-engine --type=json -p='[
  {"op":"test","path":"/spec/roles/0/name","value":"inference"},
  {"op":"replace","path":"/spec/roles/0/replicas","value":1}
]'
kubectl get roleinstance single-engine-inference-1 -w -o yaml
```

Observe the pending drain label and correlate it with the independently deployed handler's logs and request metrics. In another terminal, inspect routing and members:

```bash
kubectl get endpointslice -l kubernetes.io/service-name=single-engine -o yaml
kubectl get pod single-engine-inference-1 -o yaml
kubectl get events --sort-by=.lastTimestamp
```

The retiring instance's endpoint must stop accepting new requests before the drain completes. The instance should remain held until the drain is finished, and only then should its Pod disappear. A fast handler may complete before a watch prints the label, so use handler logs to confirm the transition. Finally, recheck instance 0's readiness and repeat inference through the Service.

If the drain stalls, stop adding test load and inspect handler permissions, traffic removal, active requests, and events. Do not clear the signal label simply to force deletion. Resume only after the handler can complete its work; otherwise keep the healthy serving instance and escalate the blocked deletion.

Return the source manifest to `replicas: 1`. To remove runtime injection later, remove only the corresponding `engineRuntimes` reference and apply during an approved interruption window. Keep the old Profile and ConfigMap until no live or rollback template needs them. Do not remove lifecycle protection while a deletion is waiting.

References: [runtime configuration](/docs/features/engine-runtime), [runnable Profile examples](https://github.com/sgl-project/rbg/tree/main/examples/basic/engine-runtime), [monitoring](/docs/features/monitoring).
