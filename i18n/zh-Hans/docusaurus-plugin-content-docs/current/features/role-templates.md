---
id: role-templates
title: 角色模板
---

角色模板（Role Templates）允许你在 RoleBasedGroup 层级定义可复用的 Pod 模板，并在多个角色中引用。这样可以减少 YAML 重复，并保证各角色配置一致。

## 概述

在 v1alpha2 中，可以在 RoleBasedGroup spec 中定义 `roleTemplates`，并通过 `templateRef` 在角色中引用。适用场景：

- 多个角色共享相似的 Pod 配置
- 希望减少 YAML 重复
- 基础模板 + 角色级差异化覆盖

## 定义角色模板

模板定义在 RoleBasedGroup spec 的顶层：

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: rbg-with-templates
spec:
  # 定义可复用模板
  roleTemplates:
    - name: nginx-base
      template:
        metadata:
          labels:
            app: nginx
        spec:
          containers:
            - name: nginx
              image: nginx:latest
              resources:
                requests:
                  memory: "64Mi"
                  cpu: "100m"

  roles:
    - name: frontend
      replicas: 2
      standalonePattern:
        templateRef:
          name: nginx-base

    - name: backend
      replicas: 3
      standalonePattern:
        templateRef:
          name: nginx-base
          patch:
            spec:
              containers:
                - name: nginx
                  ports:
                    - containerPort: 8080
```

## 模板引用

`templateRef` 字段支持：

| 字段 | 说明 |
|-------|-------------|
| `name` | 引用的 roleTemplate 名称 |
| `patch` | 在模板之上应用的 strategic merge patch |

## 使用带 Patch 的模板

可以使用 `patch` 字段按角色自定义模板：

```yaml
roleTemplates:
  - name: inference-base
    template:
      spec:
        containers:
          - name: engine
            image: inference:latest
            resources:
              requests:
                cpu: "2"
                memory: "8Gi"

roles:
  - name: prefill
    replicas: 2
    standalonePattern:
      templateRef:
        name: inference-base
        patch:
          spec:
            containers:
              - name: engine
                env:
                  - name: ROLE_TYPE
                    value: prefill
                resources:
                  requests:
                    nvidia.com/gpu: "1"

  - name: decode
    replicas: 4
    standalonePattern:
      templateRef:
        name: inference-base
        patch:
          spec:
            containers:
              - name: engine
                env:
                  - name: ROLE_TYPE
                    value: decode
                resources:
                  requests:
                    nvidia.com/gpu: "2"
```

patch 以 strategic merge 方式应用：
- 添加基础模板中不存在的新字段
- 覆盖基础模板中的已有字段
- 列表基于 merge key 合并（例如容器的 `name`）

## 完整示例

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: rbg-with-roletemplates
spec:
  # 定义多个角色共享的可复用模板
  roleTemplates:
    - name: nginx-base
      template:
        metadata:
          labels:
            app: nginx
        spec:
          containers:
            - name: nginx
              image: nginx:1.28
              resources:
                requests:
                  memory: "64Mi"
                  cpu: "100m"

  roles:
    # 直接引用模板的角色（无 patch）
    - name: frontend
      replicas: 2
      standalonePattern:
        templateRef:
          name: nginx-base

    # 引用模板并带角色级覆盖的角色
    - name: backend
      replicas: 3
      dependencies: ["frontend"]
      standalonePattern:
        templateRef:
          name: nginx-base
          patch:
            spec:
              containers:
                - name: nginx
                  ports:
                    - containerPort: 8080
                      name: http
                  resources:
                    requests:
                      memory: "128Mi"  # 覆盖基础模板
                      cpu: "200m"
```

## 模板与不同形态

模板可配合所有工作负载形态使用：

### Standalone 形态

```yaml
standalonePattern:
  templateRef:
    name: base-template
```

### Leader-Worker 形态

```yaml
leaderWorkerPattern:
  size: 4
  templateRef:
    name: base-template
  leaderTemplatePatch:
    spec:
      containers:
        - name: engine
          env:
            - name: ROLE
              value: leader
```

### 自定义组件形态

v1alpha2 的 `customComponentsPattern.components[]` 不支持 `templateRef`。角色模板可通过 `standalonePattern` 和 `leaderWorkerPattern` 中的 `templateRef` 引用，而自定义组件必须定义内联 `template`。

```yaml
customComponentsPattern:
  components:
    - name: component-1
      size: 1
      template:
        spec:
          containers:
            - name: engine
              image: example/image:latest
              env:
                - name: COMPONENT
                  value: "1"
```

## 使用场景

- **多角色推理**：同一基础镜像 + 角色专属配置
- **环境变量**：基于同一模板为不同角色设置不同环境变量
- **资源分配**：相同容器但不同资源请求
- **端口配置**：每个角色不同端口

## 示例

- [带 RoleTemplates 的 RoleBasedGroup](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbg/role-template/rbg-with-roletemplates.yaml)
