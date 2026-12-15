---
title: "Mooncake 共享 KV Cache"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## 前言

很多请求会重复同一个系统提示，或处理同一段长文档。通常每个实例都会重新计算这些前缀，即使另一个实例已经生成过同样的 KV Cache（Key/Value 缓存）。共享缓存要做的，就是把这份结果放到一个其他实例也能读取的服务里。

Mooncake Store 提供这样的分布式存储池：Master 管理元数据，Store 实例贡献内存。RBG 把它们组织成角色，并管理依赖和实例数量。本章使用 Mooncake Store 作为 SGLang HiCache（Hierarchical Cache，分层缓存）的外部存储后端，不讨论 PD 分离的 Transfer Engine 配置。

缓存服务不需要 GPU；引擎仍需要模型对应的设备。部署前先验证所用 SGLang 镜像含匹配的 Mooncake 二进制和 Python 模块。

## 部署 Master 和 Store

<BestPracticeDiagram kind="mooncake" />

图：虚线表示注册与元数据操作，双向实线表示缓存数据读写。Master 提供对象位置，缓存数据与 Store 内存池交换。本例每个 Store 贡献 10 GB 内存段，约 30 GB 为原始容量；可用容量和跨实例命中取决于后端策略及引擎兼容性。

下面是完整 RBG 示例。它基于上游配置，统一使用 TCP 和 HTTP 元数据交换，便于先排查连接。每个 Store 的 10 GB segment 配 16 GiB 内存只是示例；除 segment 本身外，还要为进程、缓冲区和协议开销留出空间：

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: mooncake-service
spec:
  roles:
    - name: mooncake-master
      replicas: 1
      servicePorts:
        - {name: rpc, port: 50051}
        - {name: metadata, port: 8080}
      standalonePattern:
        template:
          spec:
            containers:
              - name: mooncake
                image: lmsysorg/sglang:v0.5.9
                command: [mooncake_master]
                args:
                  - --rpc_address
                  - $(POD_IP)
                  - --rpc_port
                  - "50051"
                  - --http_metadata_server_host
                  - $(POD_IP)
                  - --http_metadata_server_port
                  - "8080"
                  - --enable_http_metadata_server
                  - --metrics_port
                  - "9003"
                env:
                  - name: POD_IP
                    valueFrom:
                      fieldRef: {fieldPath: status.podIP}
                ports:
                  - {name: rpc, containerPort: 50051}
                  - {name: metadata, containerPort: 8080}
                readinessProbe:
                  tcpSocket: {port: 8080}
                  periodSeconds: 10
                resources:
                  requests: {cpu: "1", memory: "1Gi"}
                  limits: {memory: "2Gi"}
    - name: mooncake-store
      replicas: 3
      dependencies: [mooncake-master]
      standalonePattern:
        template:
          spec:
            containers:
              - name: mooncake
                image: lmsysorg/sglang:v0.5.9
                command: [python3, -m, mooncake.mooncake_store_service]
                args: [--port, "8088"]
                env:
                  - name: POD_IP
                    valueFrom:
                      fieldRef: {fieldPath: status.podIP}
                  - {name: MOONCAKE_MASTER, value: "s-mooncake-service-mooncake-master:50051"}
                  - {name: MOONCAKE_TE_META_DATA_SERVER, value: "http://s-mooncake-service-mooncake-master:8080/metadata"}
                  - {name: MOONCAKE_GLOBAL_SEGMENT_SIZE, value: "10gb"}
                  - {name: MOONCAKE_LOCAL_BUFFER_SIZE, value: "0"}
                  - {name: MOONCAKE_PROTOCOL, value: tcp}
                  - {name: MOONCAKE_LOCAL_HOSTNAME, value: "$(POD_IP)"}
                ports:
                  - {name: http, containerPort: 8088}
                readinessProbe:
                  tcpSocket: {port: 8088}
                  periodSeconds: 10
                resources:
                  requests: {cpu: "2", memory: "16Gi"}
                  limits: {memory: "16Gi"}
```

同命名空间使用短 Service 名；跨命名空间使用带命名空间的域名。`dependencies` 控制 Store 首次创建前等待 Master 就绪，但不实现 Master 高可用或缓存副本策略。另外，TCP 探针只能证明进程在监听，Store 是否注册成功需要单独确认。

## 引擎接入 HiCache

引擎必须显式启用外部缓存。以下是引擎容器节选，放入 `replicas: 2` 的 `standalonePattern` Pod 模板，并补齐资源、共享内存和探针：

```yaml
name: engine
image: lmsysorg/sglang:v0.5.9
command: [python3, -m, sglang.launch_server]
args:
  - --model-path
  - Qwen/Qwen3-0.6B
  - --host
  - 0.0.0.0
  - --port
  - "8000"
  - --enable-hierarchical-cache
  - --hicache-storage-backend
  - mooncake
env:
  - {name: MOONCAKE_MASTER, value: "s-mooncake-service-mooncake-master:50051"}
  - {name: MOONCAKE_TE_META_DATA_SERVER, value: "http://s-mooncake-service-mooncake-master:8080/metadata"}
  - {name: MOONCAKE_GLOBAL_SEGMENT_SIZE, value: "0"}
  - {name: MOONCAKE_LOCAL_BUFFER_SIZE, value: "16777216"}
  - {name: MOONCAKE_PROTOCOL, value: tcp}
```

最常见的错误是配置不匹配。Master RPC 与 metadata 地址必须在 Store、引擎两侧一致；HTTP 元数据服务和 `P2PHANDSHAKE` 是不同交换方式，不能随意混用。引擎模型版本、tokenizer、缓存布局及键的命名方式也要兼容。租户隔离和数据访问策略属于缓存后端和应用设计，不是 RBG 的职责。

RDMA（Remote Direct Memory Access，远程直接内存访问）模式还需要节点网卡、设备插件、正确的设备名称和资源申请，Store 与引擎两侧均需配置；内存锁权限按实际运行时要求最小化授予，不应直接套用特权容器。

## 验证跨实例复用

```bash
kubectl apply -f mooncake-service.yaml
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=mooncake-service -o wide
kubectl logs mooncake-service-mooncake-master-0 -c mooncake --tail=100
kubectl logs mooncake-service-mooncake-store-0 -c mooncake --tail=100
```

把 Master 报告的注册节点和容量，与实际成功的 Store 对应起来。三份 10 GB segment 的原始容量约 30 GB；副本、预留和元数据开销会进一步减少可用于缓存对象的容量。

将引擎 RBG 命名为 `cache-engine` 后，在两个终端分别建立实例入口：

```bash
kubectl port-forward pod/cache-engine-inference-0 8001:8000
```

```bash
kubectl port-forward pod/cache-engine-inference-1 8002:8000
```

先向实例 0 发送固定长前缀，等待外部写入完成，再向尚未处理过该前缀的实例 1 发送相同 token 前缀。记录两实例的缓存日志、外部缓存命中指标和首 token 延迟，并与禁用外部缓存的基线比较。

判断结果时要小心数字能证明什么。Master 的 `Storage`、`Keys` 非零只能说明存在写入，不能单独证明实例 1 复用了缓存；Keys 未翻倍也不是充分证据。共享缓存依赖具体引擎的写入、驱逐和预取策略。最后，应假设内存内容会消失：Store 重启或缩容可能丢失内容，原地更新也会重启引擎进程。失效后的回退行为和可接受延迟需要单独测试。

延伸阅读：[Mooncake Store 实践](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/zh/10-deploy-mooncake-store-with-rbg.md)、[生态集成](/zh-CN/docs/features/ecosystem-integration)、[单实例部署](./standalone.md)。
