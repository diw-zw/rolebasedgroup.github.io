---
id: revision
title: Revision
---

ControllerRevision 用于保存 RBG（RoleBasedGroup）对象的历史 spec，用于判断是 RBG 本身还是它管理的工作负载发生了变化。你可以查看某个 RBG 的 ControllerRevision 来获取其历史配置。该功能默认开启，无需额外配置。

例如，应用 [RBG Base](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbg/base.yaml) 后，RBG 会自动创建 ControllerRevision。

```yaml
apiVersion: apps/v1
kind: ControllerRevision
metadata:
  labels:
    rbg.workloads.x-k8s.io/group-revision: 8676cf98bd
    rbg.workloads.x-k8s.io/group-name: nginx-cluster
  name: nginx-cluster-8676cf98bd-1
  namespace: default
  ownerReferences:
    - kind: RoleBasedGroup
      name: nginx-cluster
revision: 1
data:
  spec:
    roles:
      - name: leader
        replicas: 1
        standalonePattern:
          template:
            spec:
              containers:
                - name: nginx-leader
                  image: nginx:latest
                  ports:
                    - containerPort: 80
      - name: worker
        replicas: 3
        dependencies: ["leader"]
        standalonePattern:
          template:
            spec:
              containers:
                - name: nginx-worker
                  image: nginx:latest
                  ports:
                    - containerPort: 8080
```

RBG 创建的角色工作负载对象会带有 revision 哈希标签。

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  labels:
    rbg.workloads.x-k8s.io/group-uid: 4c81010f509b0ea495e76e1d66ed42ae9b0dc5ef
    rbg.workloads.x-k8s.io/group-name: nginx-cluster
    rbg.workloads.x-k8s.io/role-name: worker
    rbg.workloads.x-k8s.io/role-revision-worker: 6c98b798bd
  name: nginx-cluster-worker
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  labels:
    rbg.workloads.x-k8s.io/group-uid: 4c81010f509b0ea495e76e1d66ed42ae9b0dc5ef
    rbg.workloads.x-k8s.io/group-name: nginx-cluster
    rbg.workloads.x-k8s.io/role-name: leader
    rbg.workloads.x-k8s.io/role-revision-leader: bc666cd45
  name: nginx-cluster-leader
```

## 标签参考

| 标签键 | 说明 |
|-----------|-------------|
| `rbg.workloads.x-k8s.io/group-revision` | RBG 对象的 revision 哈希 |
| `rbg.workloads.x-k8s.io/group-name` | RoleBasedGroup 名称 |
| `rbg.workloads.x-k8s.io/role-name` | 角色名称 |
| `rbg.workloads.x-k8s.io/role-revision-<role>` | 具体角色的 revision 哈希 |

完整参考请见[标签、注解与环境变量](/docs/reference/variables)。
