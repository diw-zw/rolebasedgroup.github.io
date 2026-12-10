import React, { useState } from 'react';
import Link from '@docusaurus/Link';
import CodeBlock from '@theme/CodeBlock';
import { useScrollAnimation } from '@site/src/hooks/useScrollAnimation';
import { useIsZh } from '@site/src/hooks/useIsZh';

export default function QuickStart(): JSX.Element {
  const [activeTab, setActiveTab] = useState<'kubectl' | 'helm'>('kubectl');
  const [sectionRef, isVisible] = useScrollAnimation<HTMLDivElement>();
  const zh = useIsZh();

  const installCommands = {
    kubectl: zh
      ? `# 安装 RBG 控制器
kubectl apply --server-side -f https://raw.githubusercontent.com/sgl-project/rbg/main/deploy/kubectl/manifests.yaml

# 等待控制器就绪
kubectl wait deploy/rbgs-controller-manager -n rbgs-system \\
  --for=condition=available --timeout=5m`
      : `# Install RBG controller
kubectl apply --server-side -f https://raw.githubusercontent.com/sgl-project/rbg/main/deploy/kubectl/manifests.yaml

# Wait for controller to be ready
kubectl wait deploy/rbgs-controller-manager -n rbgs-system \\
  --for=condition=available --timeout=5m`,
    helm: zh
      ? `# 使用 Helm 安装 RBG
helm upgrade --install rbgs ./deploy/helm/rbgs \\
  --create-namespace \\
  --namespace rbgs-system \\
  --wait`
      : `# Install RBG with Helm
helm upgrade --install rbgs ./deploy/helm/rbgs \\
  --create-namespace \\
  --namespace rbgs-system \\
  --wait`,
  };

  return (
    <section
      ref={sectionRef}
      className={`section-white homepage-section section-animate ${isVisible ? 'animate-in' : ''}`}>
      <div className="container">
        <div className="section-header">
          <h2>{zh ? '几分钟即可上手' : 'Get Started in Minutes'}</h2>
          <p>
            {zh
              ? '只需几条命令即可部署你的第一个推理服务。RBG 可以无缝融入现有 Kubernetes 工作流。'
              : 'Deploy your first inference service with just a few commands. RBG integrates seamlessly with your existing Kubernetes workflow.'}
          </p>
        </div>
        <div className="quickstart-tabs">
          <button
            className={`quickstart-tab ${activeTab === 'kubectl' ? 'active' : ''}`}
            onClick={() => setActiveTab('kubectl')}>
            kubectl
          </button>
          <button
            className={`quickstart-tab ${activeTab === 'helm' ? 'active' : ''}`}
            onClick={() => setActiveTab('helm')}>
            Helm
          </button>
        </div>
        <div className="quickstart-code">
          <CodeBlock language="bash">{installCommands[activeTab]}</CodeBlock>
        </div>
        <div className="quickstart-links">
          <Link to="/docs/install" className="quickstart-link">
            {zh ? '查看完整安装指南' : 'View full installation guide'}
            <svg viewBox="0 0 20 20" fill="currentColor" width="16" height="16">
              <path
                fillRule="evenodd"
                d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z"
                clipRule="evenodd"
              />
            </svg>
          </Link>
          <Link to="/docs/quick_start" className="quickstart-link">
            {zh ? '快速开始教程' : 'Quick start tutorial'}
            <svg viewBox="0 0 20 20" fill="currentColor" width="16" height="16">
              <path
                fillRule="evenodd"
                d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z"
                clipRule="evenodd"
              />
            </svg>
          </Link>
        </div>
      </div>
    </section>
  );
}
