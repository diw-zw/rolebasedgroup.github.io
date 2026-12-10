import React, { useState } from 'react';
import Link from '@docusaurus/Link';
import { useScrollAnimation } from '@site/src/hooks/useScrollAnimation';
import { useIsZh } from '@site/src/hooks/useIsZh';

const patterns = [
  {
    id: 'agg-standalone',
    name: 'Aggregated Standalone',
    nameZh: '聚合单机部署',
    description: 'Deploy LLM inference on a single node when the model fits in one node\'s memory. The simplest setup for development and testing.',
    descriptionZh: '当模型可以放入单节点内存时，在单节点上部署 LLM 推理，是最适合开发与测试的简单形态。',
    useCase: 'Models under 70B parameters on single or multi-GPU nodes',
    useCaseZh: '在单卡或多卡节点上运行 70B 以下参数量的模型',
    yaml: `apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: sglang-agg-inference
spec:
  roles:
  - name: backend
    replicas: 1
    scalingAdapter:
      enable: true
    rolloutStrategy:
      type: RollingUpdate
      rollingUpdate:
        type: InPlaceIfPossible
    standalonePattern:
      template:
        spec:
          containers:
          - name: backend
            image: lmsysorg/sglang:v0.5.9
            command:
            - python3
            - -m
            - sglang.launch_server
            - --model-path
            - "Qwen/Qwen3-0.6B"
            - --port
            - "8001"
            - --tp-size
            - "1"
            resources:
              limits:
                nvidia.com/gpu: "1"`,
    link: '/docs/examples/single-node/sglang-single',
  },
  {
    id: 'agg-leader-worker',
    name: 'Aggregated LeaderWorker',
    nameZh: '聚合 LeaderWorker',
    description: 'Distribute inference across multiple GPUs within and across nodes. Uses leaderWorkerPattern for tensor parallelism.',
    descriptionZh: '在节点内和节点间的多张 GPU 上分布式运行推理，使用 leaderWorkerPattern 实现张量并行。',
    useCase: 'Models requiring tensor parallelism (TP) across multiple GPUs',
    useCaseZh: '需要跨多卡进行张量并行（TP）的模型',
    yaml: `apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: agg-lwd
spec:
  roles:
  - name: backend
    replicas: 1
    leaderWorkerPattern:
      size: 2  # 1 leader + 1 worker per instance
      template:
        spec:
          containers:
          - name: sglang
            image: lmsysorg/sglang
            command:
            - python3
            - -m
            - sglang.launch_server
            - --model-path
            - "Qwen/Qwen3-0.6B"
            - --tp-size
            - "2"
            - --dist-init-addr
            - $(RBG_LWP_LEADER_ADDRESS):6379
            - --nnodes
            - $(RBG_LWP_GROUP_SIZE)
            - --node-rank
            - $(RBG_LWP_WORKER_INDEX)
            resources:
              limits:
                nvidia.com/gpu: "1"`,
    link: '/docs/examples/multi-nodes/sglang-multi',
  },
  {
    id: 'pd-standalone',
    name: 'PD-Disaggregated',
    nameZh: 'PD 分离部署',
    description: 'Separate prefill and decode computation for optimal throughput and latency. Includes router for request dispatching.',
    descriptionZh: '将 Prefill 和 Decode 计算分离，以获得更优的吞吐和延迟，并内置用于请求分发的 Router。',
    useCase: 'High-throughput serving with prefill/decode separation',
    useCaseZh: '需要 Prefill/Decode 分离的高吞吐服务',
    yaml: `apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: sglang-pd-inference
spec:
  roles:
  - name: router
    replicas: 1
    standalonePattern:
      template:
        spec:
          containers:
          - name: router
            image: lmsysorg/sglang-router:v0.2.4
            command:
            - python3
            - -m
            - sglang_router.launch_router
            - --pd-disaggregation
  - name: prefill
    replicas: 1
    standalonePattern:
      template:
        spec:
          containers:
          - name: prefill
            image: lmsysorg/sglang:v0.5.9
            command:
            - python3
            - -m
            - sglang.launch_server
            - --disaggregation-mode
            - prefill
            - --model-path
            - "Qwen/Qwen3-0.6B"
            resources:
              limits:
                nvidia.com/gpu: "1"
  - name: decode
    replicas: 1
    standalonePattern:
      template:
        spec:
          containers:
          - name: decode
            image: lmsysorg/sglang:v0.5.9
            command:
            - python3
            - -m
            - sglang.launch_server
            - --disaggregation-mode
            - decode
            - --model-path
            - "Qwen/Qwen3-0.6B"
            resources:
              limits:
                nvidia.com/gpu: "1"`,
    link: '/docs/examples/pd-disagg/sglang-pd',
  },
  {
    id: 'pd-leader-worker',
    name: 'PD-Disaggregated LeaderWorker',
    nameZh: 'PD 分离 + LeaderWorker',
    description: 'Full production setup combining prefill/decode separation with multi-node tensor parallelism for maximum throughput.',
    descriptionZh: '面向生产的完整形态，将 Prefill/Decode 分离与多节点张量并行结合，追求最大吞吐。',
    useCase: 'Production high-throughput serving with TP + PD disaggregation',
    useCaseZh: '生产级高吞吐场景：TP + PD 分离部署',
    yaml: `apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: pd-disagg-lws
spec:
  roles:
    - name: router
      replicas: 1
      standalonePattern:
        template:
          spec:
            containers:
              - name: router
                image: lmsysorg/sglang-router:v0.2.4
                command:
                  - python3
                  - -m
                  - sglang_router.launch_router
                  - --pd-disaggregation
    - name: prefill
      replicas: 2
      leaderWorkerPattern:
        size: 4  # 1 leader + 3 workers
        template:
          spec:
            containers:
              - name: sglang
                image: lmsysorg/sglang
                command:
                  - python3
                  - -m
                  - sglang.launch_server
                  - --disaggregation-mode
                  - prefill
                  - --tp-size
                  - "4"
                resources:
                  limits:
                    nvidia.com/gpu: "1"
    - name: decode
      replicas: 4
      leaderWorkerPattern:
        size: 2  # 1 leader + 1 worker
        template:
          spec:
            containers:
              - name: sglang
                image: lmsysorg/sglang
                command:
                  - python3
                  - -m
                  - sglang.launch_server
                  - --disaggregation-mode
                  - decode
                  - --tp-size
                  - "2"
                resources:
                  limits:
                    nvidia.com/gpu: "1"`,
    link: '/docs/examples/pd-disagg/sglang-pd',
  },
];

export default function DeploymentPatterns(): JSX.Element {
  const [activePattern, setActivePattern] = useState(patterns[0].id);
  const [sectionRef, isVisible] = useScrollAnimation<HTMLDivElement>();
  const zh = useIsZh();

  const currentPattern = patterns.find((p) => p.id === activePattern)!;

  return (
    <section
      ref={sectionRef}
      className={`section-light homepage-section section-animate ${isVisible ? 'animate-in' : ''}`}>
      <div className="container">
        <div className="section-header">
          <h2>{zh ? '部署形态' : 'Deployment Patterns'}</h2>
          <p>
            {zh
              ? '从单节点开发环境到生产级分离式部署，RBG 以 Kubernetes 原生 API 支持各类推理拓扑。'
              : 'From single-node development to production-grade disaggregated serving, RBG supports all inference topologies with native Kubernetes APIs.'}
          </p>
        </div>
        <div className="pattern-tabs">
          {patterns.map((pattern) => (
            <button
              key={pattern.id}
              className={`pattern-tab ${activePattern === pattern.id ? 'active' : ''}`}
              onClick={() => setActivePattern(pattern.id)}>
              {zh ? pattern.nameZh : pattern.name}
            </button>
          ))}
        </div>
        <div className="pattern-content">
          <div className="pattern-info">
            <h3>{zh ? currentPattern.nameZh : currentPattern.name}</h3>
            <p className="pattern-description">{zh ? currentPattern.descriptionZh : currentPattern.description}</p>
            <p className="pattern-usecase">
              <strong>{zh ? '适用场景：' : 'Use case:'}</strong> {zh ? currentPattern.useCaseZh : currentPattern.useCase}
            </p>
            <Link to={currentPattern.link} className="pattern-link">
              {zh ? '查看完整示例' : 'View full example'}
              <svg viewBox="0 0 20 20" fill="currentColor" width="16" height="16">
                <path
                  fillRule="evenodd"
                  d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z"
                  clipRule="evenodd"
                />
              </svg>
            </Link>
          </div>
          <div className="pattern-code">
            <div className="pattern-code-header">
              <div className="pattern-code-dots">
                <span className="pattern-dot red"></span>
                <span className="pattern-dot yellow"></span>
                <span className="pattern-dot green"></span>
              </div>
              <span className="pattern-code-title">{currentPattern.id}.yaml</span>
            </div>
            <pre className="pattern-code-block">
              <code>{currentPattern.yaml}</code>
            </pre>
          </div>
        </div>
      </div>
    </section>
  );
}
