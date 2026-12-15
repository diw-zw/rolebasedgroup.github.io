---
title: "实例故障恢复"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## 前言

从健康的[多机实例部署](./multi-node.md)开始：`multi-engine` 使用原生 Stateful RoleInstance，一个实例含两个 Pod，每 Pod 8 张 GPU，TP16。保持模型、镜像、存储、网络和 Leader 的 8000 请求端口不变。本章会在测试命名空间删除 Worker，验证 RBG 重建的是整个实例，而不只是补一个缺失的 Pod，并确认推理随后恢复。基础示例只有一个实例，恢复期间会中断请求。

这个区别对分布式引擎很重要。存活的 Leader 仍保存着故障 Worker 的地址、rank 和通信状态；单独补建一个 Pod，并不一定能让 TP16 组重新可用。本章的恢复策略是在保持 Stateful 实例身份不变的情况下，重建受影响实例的全部成员。

准备 `kubectl`、`jq`，确认 CRD、控制器和 admission webhook 都支持 v1alpha2 恢复预算（v0.9 能力），并使用原生 RoleInstanceSet 后端。不要在生产环境注入故障。

## 配置有限次数的恢复

只替换 `multi-engine.yaml` 中的 `leaderWorkerPattern.restartPolicyConfig`，保留 `size: 2` 和完整模板。策略同时包含退避和预算，目的是避免坏镜像或错误参数导致实例被无限制反复重建：

```yaml
restartPolicyConfig:
  type: RecreateRoleInstanceOnPodRestart
  activateAfter: Ready
  baseDelaySeconds: 30
  maxDelaySeconds: 600
  maxGroupRestarts: 3
```

应用配置，等待此次配置更新完成，再记录故障前基线：

```bash
kubectl apply -f multi-engine.yaml
kubectl get roleinstanceset multi-engine-inference -o yaml
kubectl get roleinstance multi-engine-inference-0 -o yaml
kubectl wait --for=condition=Ready pod/multi-engine-inference-0-0 pod/multi-engine-inference-0-1 --timeout=30m
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=multi-engine -o json > multi-before-fault.json
kubectl get roleinstance multi-engine-inference-0 -o jsonpath='{.metadata.uid}'
```

应用后确认 RoleInstance 已观察当前 generation、current/update revision 一致，且恢复策略已传递到实例。策略变更本身走更新流程，可能重建成员；不要把这次配置更新当作待测试的故障恢复结果。

<BestPracticeDiagram kind="recovery" />

图：方框表示恢复范围。这个 Stateful 示例保持实例身份，改变的是成员 Pod 的 UID。策略需先满足生效条件，重复恢复还受退避与预算限制；第一次故障恢复不需要等待重复故障的退避间隔。

## 生效时机与触发条件

- `Ready`：当前配置代际曾经就绪后启用，保护正常的首次加载过程。
- `Created`：从实例创建开始启用，也处理首次就绪前的成员故障。
- `type: None`：关闭实例级恢复，但 kubelet 容器重启和缺失 Pod 的常规补建仍可发生。

选择启用时机时，先想清楚第一次恢复需要保护哪个阶段。启用后，原生后端可根据成员 Failed、观察到期望成员正在删除、非预期普通容器重启等信号触发恢复。单纯 Pending 或 NotReady 不会触发超时恢复；更新中的预期容器重启有相应豁免。详细边界见[故障处理](/zh-CN/docs/features/failure-handling)。

## 退避与恢复预算

第一次被接受的恢复立即开始。连续故障时，之后按示例等待 30、60、120 秒，逐步增长，最多 600 秒。`maxDelaySeconds` 必须不小于 `baseDelaySeconds`。退避限制的是反复重建带来的资源消耗，不会修复坏镜像或不兼容参数。

`maxGroupRestarts: 3` 为同一 RoleInstance UID、组件拓扑和 Pod 模板版本提供最多三次被接受的整组恢复；未设置表示不限制。恢复预算只支持原生 RoleInstanceSet 后端，必须明确写 `type: RecreateRoleInstanceOnPodRestart`，并同步更新 CRD、控制器和 admission webhook。不要通过 v1alpha1 读改写维护这些设置。

预算耗尽后，实例报告 `GroupRestartBudgetExceeded` 并停止恢复。保留的 Pod API 对象不意味着容器或日志仍然可用，请在演练前或过程中把日志导出到外部系统。事后调大预算，也不会自动解除已经耗尽的实例。

## 删除 Worker，验证整体恢复

先保存日志，因为旧 Worker 可能很快被替换。随后正常删除期望 Worker，让控制器观察到终止信号：

```bash
kubectl logs multi-engine-inference-0-1 -c engine --tail=200 > multi-worker-before.log
kubectl delete pod multi-engine-inference-0-1 --wait=false
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=multi-engine -w
```

观察到两个旧 Pod 均退出、新 Pod 已创建后，停止监听，执行：

```bash
kubectl wait --for=condition=Ready pod/multi-engine-inference-0-0 pod/multi-engine-inference-0-1 --timeout=30m
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=multi-engine -o json > multi-after-fault.json
jq -r '.items[] | [.metadata.name,.metadata.uid,.spec.nodeName] | @tsv' multi-before-fault.json multi-after-fault.json
kubectl get roleinstance multi-engine-inference-0 -o yaml
kubectl get events --sort-by=.lastTimestamp
kubectl logs multi-engine-inference-0-0 -c engine --tail=200
```

两个成员的 Pod UID 应变化，Stateful RoleInstance UID 应保持不变。这个组合正是本演练要验证的重点：实例身份保留，而所有成员作为一个一致的组被重建。检查恢复事件、重启计数、TP16 初始化和就绪状态。然后重新启动[多机验证](./multi-node.md)中的 Leader 端口转发，重复健康与聊天请求；旧 Pod 退出后，原转发会断开。

基础示例没有第二个实例。若还需验证恢复范围隔离，先准备四台满足条件的八卡节点、合计 32 张 GPU，扩为两个实例，记录全部四个 Pod UID，再删除实例 0 的 Worker；实例 1 的成员 UID 应保持不变。

## 预算耗尽后的排查与人工恢复

不要为了耗尽预算反复注入故障。如果真实连续故障耗尽预算，检查 `groupRestartCount`、`restartBudgetExhausted`、conditions、事件和已导出的日志。先修复镜像与模型兼容性、GPU 显存、网络或存储问题，再请求已耗尽的实例恢复：

```bash
kubectl annotate roleinstance multi-engine-inference-0 rbg.workloads.x-k8s.io/recover=true --overwrite
```

注解作用于 RoleInstance，不是 RBG、RoleInstanceSet 或 Pod。等待旧成员及相关 finalizer 清理，再重复 UID、就绪和推理验证。其他系统的 finalizer 由其所有者处理，不要统一移除。根因未修复时停止演练。需要撤销演练配置时，在 `multi-engine.yaml` 恢复原有恢复策略，并在允许中断的窗口应用。

延伸阅读：[上游部署中的重启配置](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/zh/01-deploy-inference-service.md)、[故障处理与恢复预算](/zh-CN/docs/features/failure-handling)。
