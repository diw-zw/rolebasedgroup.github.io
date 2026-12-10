---
id: monitoring
title: 监控
---

# 监控

RBG 工作负载就是带 RBG 专属标签的标准 Kubernetes Pod，因此可以用任何兼容 Prometheus 的技术栈进行监控。

## 前置条件

- Kubernetes 1.28 或更高版本。
- Prometheus Operator 或其他能发现 Pod 指标端点的抓取器。
- 暴露 Prometheus 指标的推理引擎。

## 指标

SGLang 和 vLLM 都暴露可抓取的 Prometheus 指标：

- **SGLang**：指标位于 9090 端口，包括请求延迟、token 吞吐和 GPU 利用率。
- **vLLM**：通过 8000 端口的 `/metrics` 端点暴露指标。

将抓取器配置为指向 RBG 创建的 Pod 即可。

## PodMonitor

如果使用 Prometheus Operator，可以为 RoleBasedGroup 拥有的 Pod 创建 `PodMonitor`：

```yaml
apiVersion: monitoring.coreos.com/v1
kind: PodMonitor
metadata:
  name: rbg-pod-monitor
  namespace: default
spec:
  selector:
    matchExpressions:
      - key: rbg.workloads.x-k8s.io/group-name
        operator: Exists
  namespaceSelector:
    any: true
  podMetricsEndpoints:
    - interval: 15s
      path: /metrics
      port: metrics
      relabelings:
        - sourceLabels:
            - __meta_kubernetes_pod_label_rbg_workloads_x_k8s_io_group_name
          targetLabel: rbg_group
        - sourceLabels:
            - __meta_kubernetes_pod_label_rbg_workloads_x_k8s_io_role_name
          targetLabel: rbg_role
        - sourceLabels:
            - __meta_kubernetes_pod_name
          targetLabel: pod
```

具体的指标端口名取决于你的 Pod 模板。上面的示例中容器端口名为 `metrics`。

## Grafana

按照 [SGLang 监控文档](https://github.com/sgl-project/sglang/blob/main/examples/monitoring/README.md)安装 Prometheus 和 Grafana。

- Grafana：`http://localhost:3000`
- Prometheus：`http://localhost:9090`

如果已有 Prometheus 在运行，可以直接导入 [SGLang Grafana 面板](https://github.com/sgl-project/sglang/blob/main/examples/monitoring/grafana/dashboards/json/sglang-dashboard.json)。

## 示例

上面的 `PodMonitor` YAML 就是完整示例；按你的工作负载调整 selector 和指标端口即可。
