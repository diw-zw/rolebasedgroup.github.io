---
id: role-dependencies
title: 角色依赖
---

角色依赖用于控制 RoleBasedGroup 内各角色的启动顺序。带依赖的角色只会在其全部被依赖角色就绪后创建，确保多角色应用具备正确的初始化顺序。

## 概述

在 RBG CR 中，每个角色都可以指定 `dependencies` 字段，列出它依赖的角色名称。由此形成依赖链：

- 没有依赖的角色最先启动
- 带依赖的角色会等待其被依赖角色就绪后再创建
- 多个角色可以依赖同一个角色
- 依赖可以形成层级（A → B → C）

## 使用场景

角色依赖在以下场景中特别有用：

- **LLM 推理服务**：Router 等待 worker 完成注册后再接收请求
- **分布式训练**：worker 等待参数服务器/协调器完成初始化
- **服务网格**：sidecar 等待主服务就绪
- **PD 分离推理**：Prefill worker 先于 decode worker 启动

## 配置

`dependencies` 字段在角色 spec 中以角色名列表的形式指定：

```yaml
spec:
  roles:
    - name: frontend
      replicas: 1
      standalonePattern:
        template:
          spec:
            containers:
              - name: frontend
                image: nginx:latest

    - name: backend
      replicas: 3
      dependencies: ["frontend"]  # backend 只在 frontend 就绪后启动
      standalonePattern:
        template:
          spec:
            containers:
              - name: backend
                image: nginx:latest
```

## 依赖模式

### 1. 简单 Router + Workers 模式

Router 先启动，worker 就绪后再向 router 注册：

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: router-workers
spec:
  roles:
    # Router 角色（无依赖，最先启动）
    - name: router
      replicas: 1
      standalonePattern:
        template:
          spec:
            containers:
              - name: router
                image: inference-router:latest

    # Worker-1（依赖 router）
    - name: worker-1
      replicas: 2
      dependencies: ["router"]
      standalonePattern:
        template:
          spec:
            containers:
              - name: worker
                image: inference-worker:latest

    # Worker-2（依赖 router）
    - name: worker-2
      replicas: 2
      dependencies: ["router"]
      standalonePattern:
        template:
          spec:
            containers:
              - name: worker
                image: inference-worker:latest
```

### 2. 层级依赖模式（PD 分离）

分离式推理可能需要层级依赖链：

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: pd-inference
spec:
  roles:
    # Gateway（入口，无依赖）
    - name: gateway
      replicas: 1
      standalonePattern:
        template:
          spec:
            containers:
              - name: gateway
                image: gateway:latest

    # Prefill worker（依赖 gateway）
    - name: prefill
      replicas: 2
      dependencies: ["gateway"]
      standalonePattern:
        template:
          spec:
            containers:
              - name: prefill
                image: prefill-engine:latest

    # Decode worker（依赖 prefill）
    - name: decode
      replicas: 2
      dependencies: ["prefill"]  # decode 在 prefill 就绪后启动
      standalonePattern:
        template:
          spec:
            containers:
              - name: decode
                image: decode-engine:latest
```

### 3. Master + 多组 Worker 模式

一个 master 角色协调多种 worker，并可选择交叉依赖：

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: master-workers
spec:
  roles:
    # Master/协调器（无依赖）
    - name: master
      replicas: 1
      standalonePattern:
        template:
          spec:
            containers:
              - name: master
                image: coordinator:latest

    # GPU worker（依赖 master）
    - name: gpu-workers
      replicas: 2
      dependencies: ["master"]
      standalonePattern:
        template:
          spec:
            containers:
              - name: gpu-worker
                image: gpu-worker:latest

    # CPU worker（依赖 master）
    - name: cpu-workers
      replicas: 2
      dependencies: ["master"]
      standalonePattern:
        template:
          spec:
            containers:
              - name: cpu-worker
                image: cpu-worker:latest

    # Monitor（依赖两类 worker）
    - name: monitor
      replicas: 1
      dependencies: ["gpu-workers", "cpu-workers"]
      standalonePattern:
        template:
          spec:
            containers:
              - name: monitor
                image: monitor:latest
```

## 依赖如何工作

当角色带有依赖时：

1. 控制器检查全部被依赖角色是否就绪（所有 Pod 处于 ready 状态）
2. 全部依赖就绪后，控制器才创建该角色的实例
3. 随着 Pod 逐渐就绪，角色的 `readyReplicas` 状态随之更新
4. 等待该角色的下游角色随后可以继续

当角色的 `status.roleStatuses[].readyReplicas` 等于期望副本数时，该角色视为“就绪”。

## 示例

- [Router + Workers 模式](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbg/dependency/role-dependencies.yaml)
