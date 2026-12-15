---
title: "发布暂停与回滚"
---

## 暂停 single-engine 的灰度

接着[指定下线与灰度](./maintenance-canary.md)：`single-engine` 的 Stateful 身份为 `[0,2,3]`，每实例 4 张 GPU、TP4；只修改了镜像，模型路径、PVC、8999 端口和 runtime/lifecycle 配置未变化。假设实例 3 的请求对比未通过，使用同一测试命名空间、`kubectl`、`jq` 和保存的 `single-before-canary.json`。不要故意部署坏镜像来演示回滚。

继续降低分区前先暂停。以下角色节选描述暂停后的状态，命令只修改 `paused`，保留当前分区与预算：

```yaml
rolloutStrategy:
  type: RollingUpdate
  rollingUpdate:
    type: InPlaceIfPossible
    paused: true
    partition: 2
    maxUnavailable: 1
```

```bash
kubectl patch rbg single-engine --type=json -p='[
  {"op":"test","path":"/spec/roles/0/name","value":"inference"},
  {"op":"add","path":"/spec/roles/0/rolloutStrategy/rollingUpdate/paused","value":true}
]'
kubectl get rbg single-engine -o json > single-failed-canary.json
kubectl get roleinstance -l rbg.workloads.x-k8s.io/group-name=single-engine -o yaml
kubectl get events --sort-by=.lastTimestamp
kubectl logs single-engine-inference-3 -c engine --tail=200 > single-canary-failed.log
```

暂停阻止后续更新，不停止运行中请求，也不回退已经更新的灰度实例。停止测试负载；生产环境通过已配置的流量控制程序摘除故障实例，并确认剩余容量。普通 Service 仍包含就绪的灰度 Pod，暂停本身不隔离流量。

## 不依赖插件，恢复保存的镜像

对比保存的配置与失败配置，确认旧镜像仍可拉取、与未改变的权重兼容。本次只恢复镜像，同时解除暂停和分区；副本数、排除项及 runtime 引用保持不变：

```bash
jq '.spec.roles[0] | {name,replicas,annotations,rolloutStrategy,image:.standalonePattern.template.spec.containers[0].image}' single-before-canary.json single-failed-canary.json
export BASE_IMAGE="$(jq -er '.spec.roles[] | select(.name == "inference") | .standalonePattern.template.spec.containers[] | select(.name == "engine") | .image | select(type == "string" and length > 0)' single-before-canary.json)"
: "${BASE_IMAGE:?未读取到旧镜像，请先核对灰度前快照}"
kubectl patch rbg single-engine --type=json -p="$(jq -nc --arg image "$BASE_IMAGE" '[
  {op:"test",path:"/spec/roles/0/name",value:"inference"},
  {op:"replace",path:"/spec/roles/0/standalonePattern/template/spec/containers/0/image",value:$image},
  {op:"add",path:"/spec/roles/0/rolloutStrategy/rollingUpdate/paused",value:false},
  {op:"add",path:"/spec/roles/0/rolloutStrategy/rollingUpdate/partition",value:0}
]')"
```

执行补丁前核对镜像值；保存文件不存在或提取失败时，从已审核的源清单恢复，不要整份应用导出的 API 对象。如果灰度还改了其他模板字段，需要恢复全部变更字段，或选择已审核的历史 revision。

## 可选：恢复保留的 ControllerRevision

RBG 用 `ControllerRevision` 保存历史模板。此备选路径需要与服务端版本匹配的自定义 `kubectl rbg` 插件；先检查 `kubectl rbg rollout --help`，参考[版本操作](/zh-CN/docs/features/revision)。原生 `kubectl rollout undo` 不是 RBG 命令。使用实际业务命名空间，从保留历史中选已验证的 revision：

```bash
export NS="$(kubectl config view --minify -o jsonpath='{.contexts[0].context.namespace}')"
export NS="${NS:-default}"
kubectl rbg rollout history single-engine -n "$NS"
export REVISION=2
kubectl rbg rollout diff single-engine -n "$NS" --revision="$REVISION"
kubectl rbg rollout undo single-engine -n "$NS" --revision="$REVISION"
```

把 `2` 替换为历史中选定的版本。`history`、`diff` 只查询，`undo` 写入配置并受更新策略约束；不必重复执行两种恢复路径。历史保留有限，应保存审核后的源清单和发布前快照。

## 核对回滚后的推进范围

回滚后重新读取 RBG。历史中的 `paused`、`partition` 等更新配置会影响推进；需要全量回滚时，将目标角色改为 `paused: false`、`partition: 0`，并核对 `maxUnavailable` 和角色间协同策略。

副本数及指定下线输入不应因模板回滚改变，已提交成员身份保持。独立的 `CoordinatedPolicy`、ConfigMap、Secret、Profile、外部 Router 配置和模型文件不是同一个历史快照，需要分别核对。尤其应确认旧镜像仍可拉取，旧模型路径可用，协议与其他角色兼容。

## 验证服务恢复

```bash
kubectl get rbg single-engine -o yaml
kubectl get roleinstance -l rbg.workloads.x-k8s.io/group-name=single-engine -o yaml
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -o custom-columns='NAME:.metadata.name,UID:.metadata.uid,IMAGE:.spec.containers[*].image'
kubectl get roleinstanceset single-engine-inference -o yaml
```

等待旧镜像到达所有可更新实例、灰度容器真正重启；立即得到的 Ready 可能仍是故障容器状态。成员 `[0,2,3]`、副本数 3、排除序号 1 应保持。重复前章在本地 19003 端口直连实例 3 的请求，再通过 8999 Service 发请求，对比同一组回答、错误和延迟。补丁或 `undo` 成功只说明配置写入，不说明推理已恢复。

若回滚停住，检查暂停、分区、不可用预算、未释放的生命周期标签、镜像拉取与模型加载错误、GPU 和节点内存。本次 standalone 演练没有 CoordinatedPolicy；将流程用于 PD 时，还需检查独立策略和跨角色协议兼容性。不要通过删除全部 Pod 绕过根因。

服务恢复后，将接受的镜像和更新策略写回 `single-engine.yaml`，保留当前副本数和排除项。通过相同验收后再恢复流量。前章的缩容收尾单独进行；版本回滚不撤销指定下线，也不恢复连续序号。

延伸阅读：[版本历史](/zh-CN/docs/features/revision)、[滚动更新实践](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/zh/03-configuring-rolling-updates.md)、[指定下线与灰度](./maintenance-canary.md)。
