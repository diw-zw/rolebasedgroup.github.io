---
title: "RI Lifecycle Hooks: RBG × Patio"
description: Uses an inference service update to explain how RBG triggers lifecycle hooks and how Patio performs onboarding/offboarding and KVCache operations.
date: 2026-11-11
toc_max_heading_level: 2
---

<div className="ri-proposal-summary" lang="en">
  <div className="proposal-eyebrow">Design Proposal <span>Provisional · Alpha</span></div>
  <p className="proposal-lead">Complete required business operations before a Pod is updated or deleted</p>
  <p>Before an inference service is updated or deleted, it may need to stop accepting new requests, wait for active requests to finish, and save its cache. This proposal uses that requirement to describe how RBG waits for Patio to finish these operations before updating or deleting Pods, and how it triggers cache restoration and service onboarding after the workload becomes ready.</p>
</div>

<!-- truncate -->

<div className="ri-proposal" lang="en">

:::info Scope
This document covers RBG lifecycle hooks and Patio business callbacks. The configurations below omit workload templates and are not directly deployable.
:::

## 01 · Motivation {#motivation}

Consider an inference service that must save its KVCache during an update. Before the update, it must first stop sending new requests to the instances being updated, wait for active requests to finish, and then save the cache. If the Pod is updated before these operations complete, active requests may be interrupted and cache saving may not finish. The controller therefore needs to know when these business operations are complete before it can continue.

Pod readiness can indicate that a workload is ready, but it alone does not prove that the cache has been restored or that the route has been registered. Business operations also need coordination. For example, if heartbeat requests keep re-registering a service after its route is unregistered, the service can receive traffic again. Binding registration and unregistration only to process start and exit cannot guarantee the required ordering during an update.

This proposal lets users declare, in their RBG definition, external operations that must run before updates and deletions and after the workload is ready. At the corresponding stages, RBG notifies Patio, and Patio invokes business callbacks. For operations that must complete before an update or deletion, RBG waits for completion confirmation before changing the workload. Users can configure their own routing and cache logic instead of embedding that business logic in the RBG controller.

## 02 · User Story {#user-story}

### Service update and deletion requirements

<figure className="proposal-figure">
  <a href="/img/ri-lifecycle-journey.en.svg" target="_blank" rel="noopener noreferrer" aria-label="Open the service update and deletion flow diagram in a new tab">
    <img src="/img/ri-lifecycle-journey.en.svg" alt="The top row shows an update: take the service offline and drain requests, save KVCache, update the service and wait for readiness, restore KVCache, then onboard again. The bottom row shows deletion: take the service offline and drain requests, save KVCache, then stop the service." width="1120" height="486" />
  </a>
  <figcaption>Figure 1 · Service update and deletion flow</figcaption>
</figure>

This example requires KVCache to be saved before both updates and deletions. “Offline” in the diagram means no new requests are accepted; the service process must still run so it can finish active requests and save the cache. Only after those operations complete may the service be updated or stopped.

### Implementing it with RBG and Patio

<figure className="proposal-figure">
  <a href="/img/ri-marker-roundtrip.en.svg" target="_blank" rel="noopener noreferrer" aria-label="Open the diagram of the RBG Controller and Patio label round trip in a new tab">
    <img src="/img/ri-marker-roundtrip.en.svg" alt="The RBG Controller writes offboarding and cache-saving labels, Patio performs the corresponding operations and clears the labels. A return arrow points to the controller, which continues the update after both labels are cleared." width="1120" height="540" loading="lazy" />
  </a>
  <figcaption>Figure 2 · Using pre-update operations as the example: the RBG Controller writes a label to notify Patio, Patio clears the label after completing the operation, and the controller continues after observing the change.</figcaption>
</figure>

Users declare the label key/value pairs that RBG should write at each stage in the RBG Role's `lifecycle`. These are operation signals. In Patio's `events.yaml`, they map those signals to business callbacks and specify execution order.

The following RBG and Patio configurations implement the flow above.

<div className="proposal-config-comparison" role="region" aria-label="RBG and Patio configuration comparison, horizontally scrollable" tabIndex={0}>
<table className="proposal-config-table">
  <thead>
    <tr>
      <th scope="col">RBG</th>
      <th scope="col">Patio</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td>

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: inference-group
spec:
  roles:
    - name: prefill
      lifecycle:
        preUpdate:
          signalLabels:
            patio.com/router: offboard
            patio.com/kv-cache: dump
        preDelete:
          signalLabels:
            patio.com/router: offboard
            patio.com/kv-cache: dump
        postReady:
          signalLabels:
            patio.com/router: onboard
            patio.com/kv-cache: restore
      engineRuntimes:
        - profileName: patio
```

      </td>
      <td>

```yaml
event_callbacks:
  start:
    - router_onboard

  hook:
    # hook used to restore kvCache and register worker to router
    - signal: "patio.com/kv-cache=restore"
      callback: kv_cache_restore
    - signal: "patio.com/router=onboard"
      callback: router_onboard

    # hook used to unregister worker from router and dump kvCache
    - signal: "patio.com/router=offboard"
      callback: router_offboard
    - signal: "patio.com/kv-cache=dump"
      callback: kv_cache_dump

  end:
    - router_offboard
```

      </td>
    </tr>
  </tbody>
</table>
</div>

On the left, `preUpdate` and `preDelete` correspond to the pre-update and pre-deletion operations in Figure 1; both declare offboarding and cache-saving signals. `postReady` corresponds to cache restoration and onboarding after the workload is ready.

The two configurations are associated by the same key/value pairs. For example, `patio.com/router: offboard` on the left appears as `patio.com/router=offboard` on the right. When Patio matches this signal, it invokes `router_offboard` to take the service offline and drain requests. `patio.com/kv-cache=dump` maps to `kv_cache_dump`, which saves the cache.

Execution order is determined by the `hook` list on the right; the order of labels on the left does not imply execution order. Although the left `postReady` lists router first, once both signals match, Patio invokes `kv_cache_restore` before `router_onboard`. The same applies before updates and deletions: offboard and drain requests first, then save the cache.

:::warning Ordered operations must set both signalLabels together
To restore the cache before onboarding, both signalLabels must be written in the same operation and executed by the same Patio Executor. If only the onboarding signalLabel is received, Patio will not wait for the restore operation even if it appears earlier in the list; it will execute onboarding.
:::

The `start` and `end` entries in the configuration apply to Patio process startup and exit. They are different from hooks triggered by RBG. Their execution timing and exit cleanup rules are described in [chapter 4](#patio).

## 03 · How RBG and Patio Pass Operation Signals {#collaboration}

<figure className="proposal-figure">
  <a href="/img/ri-marker-delivery.en.svg" target="_blank" rel="noopener noreferrer" aria-label="Open the signalLabel notification and completion confirmation path diagram in a new tab">
    <img src="/img/ri-marker-delivery.en.svg" alt="The RI Controller writes RI signalLabels and notifies the Patio Executor through Pod labels and a Downward API file. The Executor invokes Callbacks and clears the RI signalLabels through the API after success; the controller observes the change. Callbacks do not maintain signalLabels, and the notification file remains read-only." width="1120" height="512" loading="lazy" />
  </a>
  <figcaption>Figure 3 · signalLabels notify Patio through a file; operations are confirmed by clearing them through the API.</figcaption>
</figure>

An RI (RoleInstance) is an instance managed by RBG and may contain multiple Pods. Operation signals are stored in the RI's labels. RBG synchronizes these signalLabels to Pod labels and exposes them to Patio as read-only files through the Downward API. Patio therefore reads signals from files, but completion confirmation requires modifying signalLabels on the RI.

| Component | Responsibility in this process |
| ---- | ---- |
| RI Controller | Writes RI signalLabels according to lifecycle configuration; for pre-hooks, waits for completion confirmation before changing Pods. It performs no routing or cache business logic. |
| Patio Executor | Matches signalLabels, invokes Callbacks, clears the corresponding RI signalLabels through the API after success, and handles retries. It does not modify workload specs. |
| Business Callback | Performs router onboarding/offboarding, request draining, and cache saving/restoration. It does not maintain Kubernetes signalLabels itself. |

After a Callback returns successfully, the Executor initiates signalLabel removal and confirms the removal result. The arrow from RI to Controller in the diagram means the controller observed the label change; it is not a direct notification from the Callback. The Downward API file is always a read-only notification source and cannot be modified to confirm completion.

Adding and removing signalLabels must both be synchronized to Pod labels and reflected in the notification file. Ordinary metadata synchronization must not overwrite these runtime signalLabels; otherwise it could restore already-cleared signalLabels and trigger business operations again.

## 04 · How Patio Executes Callbacks {#patio}

### Event execution flow

<figure className="proposal-figure">
  <a href="/img/event-handler-flow.en.svg" target="_blank" rel="noopener noreferrer" aria-label="Open the Patio event execution flow diagram in a new tab">
    <img src="/img/event-handler-flow.en.svg" alt="Patio registers Callbacks when it starts, loads configuration, and executes start. It then receives signalLabel notifications, matches and executes Callbacks, clears the corresponding RI signalLabels after completion, and continues listening. It executes end at termination." width="1400" height="500" loading="lazy" />
  </a>
  <figcaption>Figure 4 · Patio startup, hook processing, and exit flow.</figcaption>
</figure>

When Patio starts, it first imports Callback modules to complete registration, then reads and validates configuration and builds execution lists. Registration stores function references, configuration loading selects functions, and functions are invoked only during execution. The following sections describe callback development, registration, and configuration parsing. The diagram shows only the main stages; Executor progress persistence, retries, and concurrency control are outside this proposal.

### Developing and registering Callbacks

Developers implement business operations as async functions, then use `@register_callback` to assign each one a name. Users select operations by that name in configuration. For example, `router_offboard` handles offboarding; the order of stopping heartbeat, unregistering, and draining requests is guaranteed inside the function.

```python
@register_callback("router_onboard")
async def router_onboard() -> None:
    # confirm ready -> register -> start heartbeat
    ...

@register_callback("router_offboard")
async def router_offboard() -> None:
    # stop heartbeat -> settle registration -> unregister -> drain
    ...

@register_callback("kv_cache_dump")
async def kv_cache_dump() -> None:
    # save KVCache
    ...

@register_callback("kv_cache_restore")
async def kv_cache_restore() -> None:
    # restore KVCache
    ...
```

Callbacks must be idempotent. Business operations and signalLabel removal are two steps: even if an operation already succeeded, the same Callback may be invoked again during a retry if signalLabel removal has not yet been confirmed.

The decorator stores the name and function reference in the public registry `callback_plugins`; it does not execute business logic during registration. Plugin modules share the same registration entry point, and duplicate names are rejected rather than overwritten. The registry and decorator can be sketched as follows:

```python
from collections.abc import Awaitable, Callable

EventCallback = Callable[[], Awaitable[None]]
callback_plugins: dict[str, EventCallback] = {}

def register_callback(name: str):
    def decorator(callback: EventCallback):
        if name in callback_plugins:
            raise ValueError("Callback plugin registered more than once")
        callback_plugins[name] = callback
        return callback
    return decorator

# startup: explicitly import trusted modules -> validate config -> bind
```

At startup, Patio explicitly imports trusted Callback modules so the decorators can register them. YAML only references registered names; it is not used to dynamically import Python modules.

### Loading configuration

Using the Patio configuration from the user story as input, callback names are resolved to function references in the registry from the previous section:

```yaml title="events.yaml"
event_callbacks:
  start:
    - router_onboard
  hook:
    - signal: "patio.com/kv-cache=restore"
      callback: kv_cache_restore
    - signal: "patio.com/router=onboard"
      callback: router_onboard
    - signal: "patio.com/router=offboard"
      callback: router_offboard
    - signal: "patio.com/kv-cache=dump"
      callback: kv_cache_dump
  end:
    - router_offboard
```

The code below reuses `EventCallback` and `callback_plugins` from the previous section and reads the file with PyYAML. The example shows only parsing and binding and omits validation of the configuration structure and signalLabel format; such validation must complete before any Callback executes.

```python title="Parse configuration and build execution lists"
from dataclasses import dataclass

import yaml


@dataclass(frozen=True)
class HookBinding:
    signal: str
    callback: EventCallback


def load_event_bindings(path: str):
    with open(path, encoding="utf-8") as source:
        config = yaml.safe_load(source)

    events = config["event_callbacks"]

    # Look up function references while preserving configuration order.
    # Callbacks are not invoked here.
    start_callbacks = [
        callback_plugins[name] for name in events.get("start", [])
    ]
    hook_bindings = [
        HookBinding(
            signal=item["signal"],
            callback=callback_plugins[item["callback"]],
        )
        for item in events.get("hook", [])
    ]
    end_callbacks = [
        callback_plugins[name] for name in events.get("end", [])
    ]

    return start_callbacks, hook_bindings, end_callbacks


start_callbacks, hook_bindings, end_callbacks = load_event_bindings(
    "/etc/patio/events.yaml"
)
```

The parsed result stores function references; no business operation has executed yet. The startup, exit, and one hook binding look like this:

```python title="Generated lists and binding example"
start_callbacks = [router_onboard]
end_callbacks = [router_offboard]
# hook_bindings has four items; the third is:
# HookBinding(signal="patio.com/router=offboard", callback=router_offboard)
```

`hook_bindings` preserves the YAML order. Different values for the same label key are different bindings. A binding contains only a signal and a function reference; it does not contain the lifecycle stage.

The example omits full configuration validation. If a name is not registered, the registry lookup raises `KeyError`; a load failure must be reported during startup rather than allowing Callbacks to continue. When explicit configuration is applied, the new lists replace the default bindings rather than merging with them; the surrounding configuration-loading flow handles that step.

### Startup and exit

During startup, `start_callbacks` run in order, after which the hook loop begins. In the user story, `start` invokes `router_onboard`; the function with the same name under `hook` is invoked when the onboarding signalLabel matches. Their trigger conditions differ, and `start` does not wait for `postReady`. The “restore cache, then onboard” ordering in the configuration applies to operations matched inside `hook`, not to the startup invocation.

When a termination signal is received, `end_callbacks` run in order within a bounded time. Unfinished hooks do not clear signalLabels. `end` is best-effort cleanup at exit; it does not replace `preDelete` and cannot be guaranteed under SIGKILL or node loss.

## 05 · How RBG Triggers and Tracks Lifecycle Hooks {#lifecycle}

### RI lifecycle phases

<figure className="proposal-figure">
  <a href="/img/ri-phase-state-machine.en.svg" target="_blank" rel="noopener noreferrer" aria-label="Open the RI phase state machine in a new tab">
    <img src="/img/ri-phase-state-machine.en.svg" alt="After an RI is created it enters Running. Running can enter Updating or Recovering and return to Running after completion. An update may begin during recovery, and any non-terminal state may enter Terminating because the instance is deleted." width="1000" height="350" loading="lazy" />
  </a>
  <figcaption>Figure 5 · The five RI phases and their transitions; the dashed transitions indicate instance deletion.</figcaption>
</figure>

Patio executes Callbacks, while the RI Controller decides when to trigger hooks and records instance operation progress. `phase` indicates which kind of operation the RI is performing. Hooks trigger at specified stages of those operations; `postReady` itself does not add a phase.

| Phase | Instance state represented |
| ---- | ---- |
| Creating | Establishing target Pods for each component for the first time and waiting for `readyPolicy` to be satisfied. Target changes during creation are handled in the same creation round. |
| Running | The current creation, update, or recovery has completed. This does not guarantee that the instance is Ready at this moment, nor that background business operations have completed. |
| Updating | Applying component spec, template, or revision changes, including in-place updates and Pod replacement required by the update. |
| Recovering | Independently rebuilding or replacing Pods outside an update, and waiting for rebuild, cleanup, and workload readiness conditions observed by the controller to complete. |
| Terminating | Finally deleting the RI and its member Pods until the RI is deleted. The controller no longer processes later updates or recovery. |

Phase transitions use workload readiness as observed by the RI Controller. External readiness gates such as `RoleInstanceCustomReady` do not block these transitions, but they still affect how parent controllers and external consumers determine whether an instance is Ready. An RI can therefore already be Running while background operations such as business onboarding have not completed.

NotReady does not necessarily mean Recovering. Recovering is used only when the controller confirms that it must rebuild, replace, or clean up resources and enters an independent recovery flow; ordinary readiness fluctuation is not such a case.

### When each of the four hooks triggers

| Hook | Trigger timing | Does the controller wait for completion? |
| ---- | ---- | ---- |
| `preUpdate` | After the update target is determined and before the first Pod change | Yes; Pod updates begin only after none of the configured signalLabels still match. |
| `preRecover` | Before independent recovery, gap filling, or Pod rebuild that preserves the same RI UID | Yes; recovery starts only after none of the configured signalLabels still match. |
| `postReady` | After the creation, update, or recovery target completes and the workload is Ready | No; the RI immediately enters Running, and Patio performs business operations in the background. |
| `preDelete` | Before finally deleting the RI and actively terminating member Pods | Yes; member Pods are deleted and cleanup completes only after none of the configured signalLabels still match. |

Replacing Pods during an update or recovery does not trigger `preDelete`; that hook targets final deletion of the whole RI. If the entire RI UID is replaced, the old RI follows the deletion flow and the new RI follows the creation flow.

`postReady` triggers when the current creation, update, or recovery completes. Ordinary readiness fluctuation, reconciles with no actual change, and enabling hook configuration for an RI that is already Running do not re-execute a historical `postReady`.

### Lifecycle API

Lifecycle hooks are defined on `RoleInstance.spec.lifecycle`. The fields below reuse the operations from the user story, omit the workload definition, and leave `preRecover` unset.

```yaml title="RoleInstance · Lifecycle API"
spec:
  lifecycle:
    preUpdate:
      signalLabels:
        patio.com/router: offboard
        patio.com/kv-cache: dump
    preDelete:
      signalLabels:
        patio.com/router: offboard
        patio.com/kv-cache: dump
    postReady:
      signalLabels:
        patio.com/router: onboard
        patio.com/kv-cache: restore
```

All fields below are under `spec.lifecycle`, and all four hooks use the same field structure.

| Field | Type | Description |
| ---- | ---- | ---- |
| `preUpdate` | object, optional | Pre-update hook configuration. |
| `preRecover` | object, optional | Pre-independent-recovery hook configuration. |
| `postReady` | object, optional | Post-workload-readiness hook configuration. |
| `preDelete` | object, optional | Pre-final-RI-deletion hook configuration. |
| `<Hook>.signalLabels` | `map[string]string` | Label key/value pairs used by the hook; must be non-empty when the hook is configured. |

Not configuring a hook disables it. If a hook is configured but `signalLabels` is empty, admission validation rejects it. The RI Controller writes runtime signalLabels from `signalLabels`; the Patio Executor clears those runtime labels and does not modify `spec.lifecycle`.

### How the controller records execution progress

Configuration declares what must execute; runtime state records where the current operation is. The RI below is still waiting for pre-update offboarding to complete. These fields are not intended to be set manually:

```yaml title="RoleInstance · runtime status"
metadata:
  labels:
    rbg.workloads.x-k8s.io/role-instance-hook-state: PreUpdate
    patio.com/router: offboard
status:
  phase: Updating
```

| Runtime field | Meaning in this example | Maintained by |
| ---- | ---- | ---- |
| `status.phase: Updating` | The instance has entered the update flow; this does not mean Pod changes have started. | RI Controller |
| `hook-state: PreUpdate` | The instance is currently in the pre-update hook stage. | RI Controller |
| `patio.com/router: offboard` | The signalLabel requesting Patio to perform offboarding. | Written by the RI Controller; cleared by the Patio Executor after the operation succeeds or it decides to release it. |

After signalLabels are cleared, the controller still needs to distinguish “pre-operations completed” from “pre-operations not yet triggered,” so progress cannot be determined from signalLabels alone. `hook-state` preserves the stage information and switches to Updating, Recovering, or Terminating only after a pre-hook is released; the exact persistence order is covered in the next chapter. `postReady` does not block entry into Running; its `hook-state` is cleaned up after background processing.

Patio matches operations by signalLabel key/value, not by `hook-state`. `preUpdate` and `preDelete` can therefore reuse the same offboarding signalLabel. While an old signalLabel remains, changing only `hook-state` does not prevent it from matching.

Runtime `hook-state` and signalLabels are maintained on RI labels, separately from the declarative configuration in `spec.lifecycle`. Ordinary metadata synchronization must not add or remove these runtime signalLabels, so it cannot overwrite current execution progress.

## 06 · Complete Sequence for One Update {#update-sequence}

The diagram below shows the writing and clearing of `preUpdate signalLabels` and `postReady signalLabels` during one update. The configuration examples above set two signalLabels for each hook, so an update waits for both to be released. Figure 3 showed signal delivery; this diagram shows component operations in time order.

<div className="proposal-sequence" role="region" aria-label="Update collaboration sequence, horizontally scrollable" tabIndex={0}>

```mermaid
sequenceDiagram
    participant C as RI Controller
    participant RI as RI object
    participant E as Patio / Other Hook Executor
    participant P as business Pod
    C->>RI: atomically write state=PreUpdate and preUpdate signalLabels
    C->>RI: phase=Updating
    E->>RI: observe pre-stage and matching signalLabels
    E->>P: execute preUpdate: remove from traffic and drain
    Note over E,P: on failure, keep signalLabels and retry
    E->>RI: after pre-stage success, clear preUpdate signalLabels
    C->>RI: all preUpdate signalLabels no longer match
    C->>RI: switch hook-state=Updating
    C->>P: execute in-place update or rebuild Pods
    Note right of C: target update complete and<br/>workload Ready
    C->>RI: atomically write state=PostReady and postReady signalLabels
    C->>RI: immediately switch to Running
    E->>RI: observe postReady and matching signalLabels
    Note over C: controller does not wait for business result
    E->>P: asynchronously execute postReady: validation and registration
    E->>RI: after background completion or cancellation, clear postReady signalLabels
```

</div>

Key rules:

1. **Write state and signalLabels atomically**: they are written together when entering a hook, adding no extra step. During pre-signal waiting, labels are not repeatedly restored. postReady may idempotently write an existing signalLabel.
2. **Persistent state cannot be omitted**: after the executor clears `preUpdate signalLabels`, the controller cannot immediately clear hook-state. Otherwise it could not distinguish “not yet entered PreUpdate” from “already released” after a restart. It must first preserve PreUpdate with no signalLabels, then explicitly switch to Updating.
3. **postReady does not block**: after the workload is Ready, the controller immediately enters Running. The executor asynchronously validates and registers in the background, then clears `postReady signalLabels`, after which the controller cleans up hook-state.
4. **Responsibility boundaries**: the controller performs no concrete business logic, and the executor does not modify workload specs. After completing an operation or deciding to release it, the executor clears the signalLabel it owns; if synchronization fails, it keeps the signalLabel and retries with its own backoff.

</div>
