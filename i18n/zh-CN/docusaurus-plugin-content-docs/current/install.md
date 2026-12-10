---
id: install
title: 安装
---

# 安装

将 RBG 安装到 Kubernetes 集群中。

## 前置条件

- Kubernetes 1.28 或更高版本。
- 至少一个节点可为 RBG controller manager 提供 1 CPU 和 1 GiB 内存。
- 已配置可访问集群的 `kubectl`。
- 使用 Helm 安装时，需要 Helm 3.8 或更高版本。
- 如果通过 tag 安装最新发布版本，需要可以访问 GitHub。

## 安装正式发布版本

推荐使用已发布的 Helm Chart。

以下命令利用 GitHub Release 重定向获取最新版本号，无需 `gh` CLI：

```bash
VERSION=$(curl -fsSL -o /dev/null \
  -w '%{url_effective}' \
  https://github.com/sgl-project/rbg/releases/latest \
  | sed -E 's#.*/tag/v([^/]+)$#\1#')

helm upgrade --install rbgs \
  https://github.com/sgl-project/rbg/releases/download/v${VERSION}/rbgs-${VERSION}.tgz \
  --namespace rbgs-system \
  --create-namespace \
  --wait
```

等待控制器可用：

```bash
kubectl wait deploy/rbgs-controller-manager \
  -n rbgs-system \
  --for=condition=available \
  --timeout=5m
```

验证已安装的 CRD：

```bash
kubectl get crd \
  rolebasedgroups.workloads.x-k8s.io \
  rolebasedgroupsets.workloads.x-k8s.io \
  roleinstancesets.workloads.x-k8s.io \
  roleinstances.workloads.x-k8s.io \
  rolebasedgroupscalingadapters.workloads.x-k8s.io \
  coordinatedpolicies.workloads.x-k8s.io \
  clusterengineruntimeprofiles.workloads.x-k8s.io
```

## 从源码安装

如果要在本地代码库上测试，可以使用生成的 kubectl 清单或 Helm Chart：

```bash
# kubectl
kubectl apply --server-side -f ./deploy/kubectl/manifests.yaml

# Helm
helm upgrade --install rbgs ./deploy/helm/rbgs \
  --namespace rbgs-system \
  --create-namespace \
  --wait
```

也可以使用 Makefile 快捷命令：

```bash
make helm-deploy
```

## CRD 升级器

Helm Chart 会通过 `pre-install`/`pre-upgrade` Job 安装和升级 CRD，默认开启。

| 键 | 说明 | 默认值 |
|---|---|---|
| `crdUpgrade.enabled` | 是否启用 CRD 升级 Job | `true` |
| `crdUpgrade.image.repository` | CRD 升级器镜像仓库 | `rolebasedgroup/rbgs-upgrade-crd` |
| `crdUpgrade.image.tag` | CRD 升级器镜像 tag | chart app 版本 |
| `crdUpgrade.ttlSecondsAfterFinished` | Job 完成后的 TTL | `259200` |
| `crdUpgrade.backoffLimit` | Job 重试上限 | `3` |
| `crdUpgrade.tolerations` | Job Pod 的容忍度 | `[{operator: Exists}]` |
| `crdUpgrade.nodeSelector` | Job Pod 的节点选择器 | `{}` |

如需自行管理 CRD：

```bash
kubectl apply --server-side -f config/crd/bases/

helm upgrade --install rbgs deploy/helm/rbgs \
  --namespace rbgs-system \
  --create-namespace \
  --set crdUpgrade.enabled=false \
  --wait
```

## 已废弃的工作负载类型

在迁移完成之前，Chart 会继续为 `v1alpha1` 的 `Deployment`、`StatefulSet` 和 `LeaderWorkerSet` 角色提供兼容。

| 取值 | 行为 |
|---|---|
| `true` | 兼容模式。存量废弃角色继续调和；新增使用会被拒绝。 |
| `false` | 严格模式。拒绝废弃角色类型，并关闭对应的 RBAC/watch。 |

对于没有存量对象的新安装，建议设置：

```bash
--set controller.deprecatedWorkloadTypes.enabled=false
```

存量用户应先完成 [v1alpha1 到 v1alpha2 的迁移](/docs/migration-v1alpha1-to-v1alpha2)，再切换到严格模式。

## 卸载

使用 Helm 时：

```bash
# 仅删除控制器；CRD 和 RBG 资源会被保留
helm uninstall rbgs --namespace rbgs-system

# 可选：删除 CRD 及所有 RBG 管理的资源
kubectl delete -f config/crd/bases/
```

使用 kubectl 清单时：

```bash
kubectl delete -f deploy/kubectl/manifests.yaml
```
