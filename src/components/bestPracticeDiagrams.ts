export type LocalizedText = { en: string; zh: string };
export type Tone = 'neutral' | 'accent' | 'success' | 'warning';
export type DiagramNode = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text: LocalizedText;
  tone: Tone;
  progress?: number;
  glyph?: 'pod' | 'file' | 'signal' | 'device';
  facets?: { glyph: 'pod' | 'device'; text: LocalizedText }[];
  badge?: LocalizedText;
  state?: 'fault' | 'pending' | 'changed';
  resources?: number;
  tokens?: { ordinal: number; state: 'retained' | 'excluded' | 'added' }[];
  capacity?: { role: string; ready: number; target: number }[];
};
export type DiagramGroup = {
  x: number;
  y: number;
  width: number;
  height: number;
  title: LocalizedText;
};
export type DiagramEdge = {
  points: [number, number][];
  dashed?: boolean;
  both?: boolean;
  label?: { x: number; y: number; text: LocalizedText };
  channel?: 'configuration' | 'cooperation' | 'traffic';
};
export type Diagram = {
  title: LocalizedText;
  description: LocalizedText;
  height: number;
  groups: DiagramGroup[];
  nodes: DiagramNode[];
  edges: DiagramEdge[];
  legend: LocalizedText;
  headers?: { x: number; y: number; text: LocalizedText }[];
  boundaries?: { x: number; y: number; height: number }[];
};

const t = (en: string, zh: string): LocalizedText => ({ en, zh });
const node = (
  id: string, x: number, y: number, width: number, height: number,
  en: string, zh: string, tone: Tone = 'neutral', progress?: number,
): DiagramNode => ({ id, x, y, width, height, text: t(en, zh), tone, progress });
const group = (
  x: number, y: number, width: number, height: number, en: string, zh: string,
): DiagramGroup => ({ x, y, width, height, title: t(en, zh) });
const edge = (
  points: [number, number][], dashed = false, both = false,
  label?: DiagramEdge['label'], channel?: DiagramEdge['channel'],
): DiagramEdge => ({ points, dashed, both, label, channel });
const label = (x: number, y: number, en: string, zh: string) => ({ x, y, text: t(en, zh) });

function pdDiagram(): Diagram {
  return {
    title: t('PD request routing and cache transfer', 'PD 请求路径与缓存传输'),
    description: t(
      'DeepSeek V4.1 Flash runs in separate Prefill and Decode instances, each with one Pod, four GPUs, and tensor parallelism 4. Router accepts requests on 8000; engines serve HTTP on 8999 and transfer KV Cache through Mooncake over RDMA. Prefill uses bootstrap port 8998.',
      'DeepSeek V4.1 Flash 分别运行在 Prefill、Decode 实例中，各有一个 Pod、4 张 GPU，张量并行度为 4。Router 在 8000 接收请求，引擎在 8999 提供 HTTP 服务，通过 Mooncake/RDMA 传输 KV Cache；Prefill 的 bootstrap 端口为 8998。'),
    height: 588,
    groups: [group(24, 140, 752, 376, 'RoleBasedGroup pd-inference · 8 GPUs total', 'RoleBasedGroup pd-inference · 合计 8 张 GPU')],
    nodes: [
      node('client', 120, 70, 180, 48, 'Client', '客户端'),
      node('service', 360, 70, 180, 48, 'Request Service\npd-inference:8000', '请求 Service\npd-inference:8000'),
      node('router', 280, 180, 240, 60, 'Router · 1 Pod\nCPU · HTTP 8000', 'Router · 1 个 Pod\nCPU · HTTP 8000', 'accent'),
      { ...node('prefill', 80, 282, 260, 216, 'Prefill · 1 instance\nHTTP 8999 · bootstrap 8998', 'Prefill · 1 个实例\nHTTP 8999 · bootstrap 8998', 'accent'), resources: 4,
        facets: [{ glyph: 'pod', text: t('1 Pod · TP4\nProcess input', '1 个 Pod · TP4\n处理输入') },
          { glyph: 'device', text: t('4 GPUs\nRDMA × 1', '4 张 GPU\nRDMA × 1') }] },
      { ...node('decode', 460, 282, 260, 216, 'Decode · 1 instance\nHTTP 8999', 'Decode · 1 个实例\nHTTP 8999', 'accent'), resources: 4,
        facets: [{ glyph: 'pod', text: t('1 Pod · TP4\nGenerate output', '1 个 Pod · TP4\n生成输出') },
          { glyph: 'device', text: t('4 GPUs\nRDMA × 1', '4 张 GPU\nRDMA × 1') }] },
    ],
    edges: [
      edge([[300, 94], [360, 94]]),
      edge([[450, 118], [450, 130], [400, 130], [400, 180]]),
      edge([[400, 240], [400, 260], [210, 260], [210, 282]]),
      edge([[400, 240], [400, 260], [590, 260], [590, 282]]),
      edge([[340, 366], [460, 366]], true, false, label(400, 346, 'KV Cache', 'KV Cache')),
    ],
    legend: t('Solid: requests · Dashed: Mooncake/RDMA KV Cache · Each engine Pod: 4 GPUs, TP4', '实线：请求 · 虚线：Mooncake/RDMA KV Cache · 每个引擎 Pod：4 张 GPU、TP4'),
  };
}

function runtimeDiagram(wrapper: boolean): Diagram {
  return {
    title: t(wrapper ? 'Runtime cooperation with a Wrapper' : 'Runtime cooperation without a Wrapper',
      wrapper ? '有 Wrapper 的运行时协作' : '无 Wrapper 的运行时协作'),
    description: t(
      'RBG manages RoleInstance. Patio coordinates lifecycle and feedback. Router requests go directly to Engine; an optional Wrapper adapts the launch command.',
      'RBG 管理 RoleInstance，Patio 协调生命周期和反馈；Router 请求直接到 Engine，可选 Wrapper 适配启动命令。'),
    height: 410,
    groups: [group(244, 164, 532, 176, 'Engine Pod', '引擎 Pod')],
    nodes: [
      node('controller', 24, 80, 180, 64, 'RBG Controller', 'RBG 控制器'),
      node('instance', 24, 176, 180, 64, 'RoleInstance', 'RoleInstance'),
      node('router', 614, 80, 140, 64, 'Router', 'Router', 'accent'),
      node('patio', 266, 220, 145, 90, 'Patio\nLifecycle\ncoordination', 'Patio\n生命周期\n协调'),
      ...(wrapper ? [node('wrapper', 444, 220, 135, 90, 'Wrapper\nLaunch\nadaptation', 'Wrapper\n启动命令\n适配')] : []),
      node('engine', 614, 220, 140, 90, 'Engine\nInference', 'Engine\n执行推理', 'accent'),
    ],
    edges: [
      edge([[114, 144], [114, 176]]),
      edge([[204, 208], [236, 208], [236, 265], [266, 265]], true, true,
        label(120, 272, 'Progress / state', '实例推进 / 状态')),
      edge([[684, 144], [684, 220]], false, false, label(684, 188, 'Requests', '请求')),
      ...(wrapper ? [
        edge([[411, 265], [444, 265]], true, true),
        edge([[579, 265], [614, 265]]),
      ] : [edge([[411, 265], [614, 265]], true, false, label(512, 250, 'Engine HTTP', '引擎 HTTP 接口'))]),
    ],
    legend: t('Dashed: lifecycle cooperation / feedback · Router requests bypass helpers', '虚线：生命周期协作 / 反馈 · Router 请求不经过辅助容器'),
  };
}

function runtimeComparison(): Diagram {
  const forms = [0, 400].map(offset => ({
    groups: [
      group(24 + offset, 72, 352, 362, offset ? 'B · Without Wrapper' : 'A · With Wrapper', offset ? '形式 B · 无 Wrapper' : '形式 A · 有 Wrapper'),
      group(36 + offset, 268, 328, 148, 'Engine Pod', '引擎 Pod'),
    ],
    nodes: [
      node(`controller-${offset}`, 40 + offset, 122, 152, 46, 'RBG Controller', 'RBG 控制器'),
      node(`instance-${offset}`, 40 + offset, 184, 152, 46, 'RoleInstance', 'RoleInstance'),
      node(`router-${offset}`, 256 + offset, 122, 104, 46, 'Router', 'Router', 'accent'),
      node(`patio-${offset}`, 48 + offset, 320, offset ? 112 : 88, 64, 'Patio\nLifecycle', 'Patio\n生命周期'),
      ...(!offset ? [node('wrapper-0', 152, 320, 88, 64, 'Wrapper\nLaunch', 'Wrapper\n启动适配')] : []),
      node(`engine-${offset}`, 256 + offset, 320, 104, 64, 'Engine\nInference', 'Engine\n执行推理', 'accent'),
    ],
    edges: [
      edge([[116 + offset, 168], [116 + offset, 184]]),
      edge([[92 + offset, 230], [92 + offset, 320]], true, false, label(66 + offset, 250, '↓ Advance', '↓ 实例推进')),
      edge([[112 + offset, 320], [112 + offset, 230]], true, false, label(174 + offset, 250, '↑ State', '↑ 状态反馈')),
      edge([[308 + offset, 168], [308 + offset, 320]], false, false, label(308 + offset, 230, 'Requests', '请求')),
      ...(!offset ? [edge([[136, 352], [152, 352]], true, true), edge([[240, 352], [256, 352]])]
        : [edge([[560, 352], [656, 352]], true, false, label(608, 298, 'HTTP', 'HTTP'))]),
    ],
  }));
  return {
    title: t('Two runtime cooperation modes', '两种运行时接法对照'),
    description: t('A uses Patio ↔ Wrapper → Engine; B uses Patio → Engine HTTP. Downward arrows advance the instance; upward arrows report state. In both forms, Router requests go directly to Engine.',
      '形式 A 为 Patio 与 Wrapper 双向协作，再启动 Engine；形式 B 为 Patio 直接访问引擎 HTTP 接口。向下箭头推进实例，向上箭头反馈状态；两种形式的 Router 请求都直达 Engine。'),
    height: 520,
    groups: forms.flatMap(form => form.groups),
    nodes: forms.flatMap(form => form.nodes),
    edges: forms.flatMap(form => form.edges),
    legend: t('↓ Instance advance · ↑ State feedback · Dashed: cooperation · Router → Engine', '↓ 实例推进 · ↑ 状态反馈 · 虚线：运行时协作 · Router 请求直达 Engine'),
  };
}

function compactDiagram(diagram: Diagram): Diagram {
  const ratio = 0.88;
  const y = (value: number) => value <= 60 ? value : 60 + (value - 60) * ratio;
  return {
    ...diagram,
    height: y(diagram.height - 60) + 60,
    headers: diagram.headers?.map(item => ({ ...item, y: y(item.y) })),
    boundaries: diagram.boundaries?.map(item => ({ ...item, y: y(item.y), height: item.height * ratio })),
    groups: diagram.groups.map(item => ({ ...item, y: y(item.y), height: item.height * ratio })),
    nodes: diagram.nodes.map(item => ({ ...item, y: y(item.y), height: item.height * ratio })),
    edges: diagram.edges.map(item => ({
      ...item,
      points: item.points.map(([x, value]) => [x, y(value)] as [number, number]),
      label: item.label ? { ...item.label, y: y(item.label.y) } : undefined,
    })),
  };
}

const diagrams = {
  overview: {
    title: t('Three roles form one inference service', '三个角色共同提供推理服务'),
    description: t('Router receives client requests and routes them to independent Prefill and Decode roles. Prefill handles input and Decode generates output. This overview omits deployment-specific Pod and device counts.',
      'Router 接收客户端请求，并分发到独立的 Prefill、Decode 角色；Prefill 处理输入，Decode 生成输出。本图省略具体部署的 Pod 和设备数量。'),
    height: 394,
    groups: [group(220, 72, 556, 252, 'RoleBasedGroup · independent roles', 'RoleBasedGroup · 角色独立管理')],
    nodes: [
      node('client', 24, 126, 164, 58, 'Client request', '客户端请求'),
      node('router', 384, 126, 220, 58, 'Router', 'Router', 'accent'),
      node('prefill', 244, 226, 224, 72, 'Prefill\nProcess input', 'Prefill\n处理输入', 'accent'),
      node('decode', 528, 226, 224, 72, 'Decode\nGenerate output', 'Decode\n生成输出', 'accent'),
    ],
    edges: [edge([[188, 155], [384, 155]]),
      edge([[494, 184], [494, 204], [356, 204], [356, 226]]),
      edge([[494, 184], [494, 204], [640, 204], [640, 226]])],
    legend: t('Roles scale independently · Detailed request and cache paths are shown in the PD chapter', '各角色独立扩缩容 · 详细请求路径与缓存传输见 PD 分离章节'),
  },
  pd: pdDiagram(),
  standalone: {
    title: t('Single-Pod instance: ownership and request entry', '单 Pod 实例：资源层级与请求入口'),
    description: t('One DeepSeek V4.1 Flash instance contains one Pod with four GPUs and tensor parallelism 4. RBG manages the role through RoleInstanceSet and RoleInstance. Client requests reach the ready Engine Pod through a ClusterIP Service on port 8999.',
      '一个 DeepSeek V4.1 Flash 实例包含一个 Pod，使用 4 张 GPU，张量并行度为 4。RBG 通过 RoleInstanceSet 和 RoleInstance 管理角色；客户端请求经 8999 端口的 ClusterIP Service 访问就绪的引擎 Pod。'),
    height: 360,
    groups: [],
    nodes: [
      node('rbg', 24, 80, 172, 72, 'RoleBasedGroup\nsingle-engine', 'RoleBasedGroup\nsingle-engine'),
      node('ris', 224, 80, 172, 72, 'RoleInstanceSet\ninference', 'RoleInstanceSet\ninference'),
      node('ri', 424, 80, 160, 72, 'RoleInstance\nreplicas: 1\nstandalonePattern', 'RoleInstance\nreplicas: 1\nstandalonePattern'),
      { ...node('pod', 624, 80, 152, 104, 'Engine Pod\nTP4', '引擎 Pod\nTP4', 'accent'), glyph: 'pod', resources: 4 },
      node('client', 80, 218, 150, 64, 'Client', '客户端'),
      node('service', 320, 218, 190, 64, 'ClusterIP Service\nsingle-engine:8999', 'ClusterIP Service\nsingle-engine:8999', 'accent'),
    ],
    edges: [
      edge([[196, 116], [224, 116]]), edge([[396, 116], [424, 116]]), edge([[584, 116], [624, 116]]),
      edge([[230, 250], [320, 250]], true),
      edge([[510, 250], [700, 250], [700, 184]], true, false, label(700, 217, 'Ready endpoint', '就绪端点')),
    ],
    legend: t('1 instance × 1 Pod × 4 GPUs · TP4 · Solid: ownership · Dashed: requests', '1 个实例 × 1 个 Pod × 4 张 GPU · TP4 · 实线：资源层级 · 虚线：请求'),
  },
  multinode: {
    title: t('Two eight-GPU nodes form one inference instance', '两台八卡机器组成一个推理实例'),
    description: t('One RoleInstance contains a Leader on Node A and a Worker on Node B. Each Pod uses eight GPUs, giving 16 GPUs and tensor parallelism 16 per instance. The Service selects only the Leader.',
      '一个 RoleInstance 包含 Node A 上的 Leader 和 Node B 上的 Worker。每个 Pod 使用 8 张 GPU，单实例合计 16 张 GPU，张量并行度为 16；Service 只选择 Leader。'),
    height: 394,
    groups: [
      group(220, 72, 556, 252, 'RoleInstance 0 · replicas: 1 · size: 2 · TP16', 'RoleInstance 0 · replicas: 1 · size: 2 · TP16'),
      group(244, 132, 212, 168, 'Node A · 8 GPUs', 'Node A · 8 张 GPU'),
      group(534, 132, 212, 168, 'Node B · 8 GPUs', 'Node B · 8 张 GPU'),
    ],
    nodes: [
      node('service', 24, 188, 164, 80, 'Request Service\nLeaderOnly', '请求 Service\nLeaderOnly'),
      { ...node('leader', 260, 188, 180, 104, 'Leader Pod\nIndex 0 · request entry', 'Leader Pod\n序号 0 · 请求入口', 'accent'), glyph: 'pod', resources: 8 },
      { ...node('worker', 550, 188, 180, 104, 'Worker Pod\nIndex 1 · computation', 'Worker Pod\n序号 1 · 分布式计算', 'accent'), glyph: 'pod', resources: 8 },
    ],
    edges: [edge([[188, 228], [260, 228]]), edge([[440, 228], [550, 228]], false, true,
      label(495, 212, 'Communication', '分布式通信'))],
    legend: t('1 instance × 2 Pods × 8 GPUs = 16 GPUs · Tensor parallelism: 16', '1 个实例 × 2 个 Pod × 8 张 GPU = 16 张 GPU · 张量并行度 16'),
  },
  'runtime-overview': {
    title: t('Runtime injection and engine cooperation', '运行时能力注入与引擎协作'),
    description: t(
      'Roles explicitly reference a ClusterEngineRuntimeProfile. The RBG controller merges its containers, volumes, and patches into Pod templates. Init containers prepare shared dependencies. A Patio sidecar coordinates with the engine; Wrapper and Plugins are optional. External services provide metrics collection, model weights, cache storage, and request routing according to the deployed runtime and engine configuration.',
      '角色显式引用 ClusterEngineRuntimeProfile，RBG 控制器将容器、卷和补丁合并进 Pod 模板。初始化容器准备共享依赖，Patio 辅助容器与引擎协作；Wrapper 和 Plugins 可选。外部服务按实际运行时与引擎配置提供指标采集、模型权重、缓存存储和请求路由。'),
    height: 928,
    groups: [
      group(24, 72, 752, 186, 'Reusable configuration and explicit role references', '发布可复用配置，由角色显式引用'),
      group(24, 328, 516, 532, 'A Pod belonging to one RoleInstance', '一个 RoleInstance 的 Pod'),
      group(246, 472, 276, 364, 'Engine container', '引擎容器'),
      group(602, 328, 174, 532, 'External services', '外部服务'),
    ],
    nodes: [
      node('profile', 44, 124, 276, 108,
        'ClusterEngineRuntimeProfile\nSidecars / init containers / volumes\nContainer patches',
        'ClusterEngineRuntimeProfile\n辅助容器 / 初始化容器 / 卷\n容器补丁', 'accent'),
      node('role', 440, 124, 316, 108,
        'single-engine · inference\nengineRuntimes.profileName\ntargetContainers → engine',
        'single-engine · inference\nengineRuntimes.profileName\ntargetContainers → engine', 'accent'),
      node('patio', 44, 396, 172, 88,
        'Runtime Sidecar\nPatio\nLifecycle / metrics', 'Runtime Sidecar\nPatio\n生命周期 / 指标', 'success'),
      node('init', 44, 576, 172, 84,
        'initContainers\nInstall dependencies\nOptional', 'initContainers\n安装运行时依赖\n可选'),
      node('volumes', 44, 746, 172, 88,
        'Shared volumes\nvolumeMounts\nSidecar / Engine', '共享卷\nvolumeMounts\nSidecar / Engine'),
      node('wrapper', 264, 544, 238, 86,
        'Wrapper\nAdapt command\nOptional', 'Wrapper\n包装启动命令\n可选', 'success'),
      node('engine', 264, 716, 238, 80,
        'Inference Engine\nServing process', 'Inference Engine\n推理引擎进程', 'accent'),
      node('observability', 618, 396, 142, 88,
        'Observability\nARMS / XTrace\nGrafana', '观测服务\nARMS / XTrace\nGrafana', 'warning'),
      node('model', 618, 544, 142, 70,
        'Model Store\nModel weights', 'Model Store\n模型权重', 'warning'),
      node('cache', 618, 662, 142, 70,
        'KV Store\nCache storage', 'KV Store\n缓存存储', 'warning'),
      node('router', 618, 780, 142, 64,
        'Router / Proxy\nRequests', 'Router / Proxy\n推理请求', 'warning'),
    ],
    edges: [
      edge([[320, 178], [440, 178]], false, false,
        label(380, 158, 'Reference', '显式引用'), 'configuration'),
      edge([[598, 232], [598, 286], [282, 286], [282, 328]], false, false,
        label(414, 286, 'Controller merges Pod templates', '控制器合并 Pod 模板'), 'configuration'),
      edge([[130, 660], [130, 746]], false, false,
        label(130, 704, 'Copy files', '写入依赖'), 'configuration'),
      edge([[216, 790], [246, 790]], false, false, undefined, 'configuration'),
      edge([[216, 468], [236, 468], [236, 740], [264, 740]], true, true,
        label(236, 700, 'Control / state', '控制 / 状态'), 'cooperation'),
      edge([[383, 630], [383, 716]], true, false,
        label(383, 666, 'Launch engine', '启动引擎'), 'cooperation'),
      edge([[216, 440], [618, 440]], false, false,
        label(418, 420, 'Metrics / traces', '采集 / 上报'), 'traffic'),
      edge([[618, 579], [552, 579], [552, 724], [502, 724]], false, false,
        label(552, 636, 'Load', '加载模型'), 'traffic'),
      edge([[618, 697], [572, 697], [572, 756], [502, 756]], false, true,
        label(572, 748, 'Dump / restore', '转储 / 恢复'), 'traffic'),
      edge([[618, 812], [592, 812], [592, 788], [502, 788]], false, false,
        label(566, 804, 'Requests', '推理请求'), 'traffic'),
    ],
    legend: t('Blue: configuration · Green dashed: runtime cooperation · Orange: requests / data',
      '蓝线：配置注入 · 绿虚线：运行时协作 · 橙线：请求 / 数据'),
  },
  'runtime-comparison': runtimeComparison(),
  'runtime-wrapper': runtimeDiagram(true),
  'runtime-direct': runtimeDiagram(false),
  deletion: {
    title: t('Deletion waits for external drain completion', '删除前等待外部排空完成'),
    description: t('Three stages show deletion signaling, external traffic removal and drain, and release of the deletion gate. Horizontal arrows connect stages; vertical arrows order the actions inside each stage. Matching labels are cleared only after drain completes.',
      '三个阶段依次表示发起删除信号、外部程序摘流排空、解除删除等待。横向箭头连接阶段，纵向箭头表示阶段内的操作顺序；排空完成后才移除匹配标签。'),
    height: 392,
    groups: [
      group(24, 72, 224, 246, 'Signal deletion', '发起删除信号'),
      group(288, 72, 224, 246, 'External handler', '外部程序摘流排空'),
      group(552, 72, 224, 246, 'Release deletion gate', '解除删除等待'),
    ],
    nodes: [
      node('controller', 36, 124, 200, 72, 'Controller\nInstance Terminating', '控制器\n实例进入 Terminating'),
      { ...node('signal', 36, 228, 200, 72, 'Write signalLabels\nBlock deletion', '写入 signalLabels\n阻止工作负载删除', 'warning'), glyph: 'signal', state: 'pending' },
      node('traffic', 300, 124, 200, 72, 'Remove traffic\nStop new requests', '摘流\n停止接收新请求', 'accent'),
      node('drain', 300, 228, 200, 72, 'Drain requests\nWait for completion', '排空已有请求\n等待处理完成', 'accent'),
      node('clear', 564, 124, 200, 72, 'External handler\nClear matching labels', '外部处理程序\n移除匹配标签'),
      node('delete', 564, 228, 200, 72, 'Controller\nContinue deletion', '控制器\n继续删除', 'success'),
    ],
    edges: [edge([[248, 195], [288, 195]]), edge([[512, 195], [552, 195]]),
      edge([[136, 196], [136, 228]]), edge([[400, 196], [400, 228]]), edge([[664, 196], [664, 228]])],
    legend: t('Horizontal: stages · Vertical: actions · Clear labels after drain completes', '横向箭头：阶段推进 · 纵向箭头：阶段内操作 · 排空完成后移除标签'),
  },
  recovery: {
    title: t('multi-engine: recover after Worker failure', 'multi-engine：Worker 故障后整体恢复'),
    description: t('A Worker fault triggers replacement of every member in the affected instance. Members load the model and initialize communication; other instances remain outside the recovery scope.',
      'Worker 故障触发重建该实例的全部成员，重新加载模型并初始化通信；其他实例不在恢复范围内。'),
    height: 570,
    groups: [
      group(24, 80, 752, 310, 'multi-engine-inference-0 · recovery boundary', 'multi-engine-inference-0 · 恢复范围'),
      group(40, 122, 224, 252, 'Member failure', '成员发生故障'),
      group(288, 122, 224, 252, 'Recreate all members', '整体重建成员'),
      group(536, 122, 224, 252, 'Initialize and recover', '初始化后恢复就绪'),
    ],
    nodes: [
      ...[0, 1, 2].flatMap(stage => ['Leader', 'Worker'].map((member, index): DiagramNode => {
        const fault = stage === 0 && index === 1;
        const uid = `${index ? 'W' : 'L'}${stage ? 2 : 1}`;
        const en = stage === 0 ? (index ? 'failed' : 'waiting') : stage === 1 ? 'recreated' : (index ? 'communication ready' : 'model loaded');
        const zh = stage === 0 ? (index ? '故障' : '等待旧连接') : stage === 1 ? '重建' : (index ? '通信就绪' : '模型已加载');
        return {
          ...node(`${member.toLowerCase()}-${stage}`, 52 + stage * 248, 180 + index * 98, 200, 84,
            `${member}\nUID ${uid} · ${en}`, `${member}\nUID ${uid} · ${zh}`, fault ? 'warning' : stage === 2 ? 'success' : 'neutral'),
          glyph: 'pod',
          badge: stage === 0 ? t(fault ? 'Fault' : 'Waiting', fault ? '故障' : '存活等待') : stage === 1 ? t('New UID', '新 UID') : t('Ready', '就绪'),
          state: fault ? 'fault' : stage === 1 ? 'pending' : stage === 2 ? 'changed' : undefined,
        };
      })),
      node('other', 52, 436, 300, 60, 'Optional instance 1\nNot recreated by this recovery', '可选：扩出的实例 1\n不因本次恢复重建'),
    ],
    edges: [edge([[264, 248], [288, 248]]), edge([[512, 248], [536, 248]]),
      edge([[760, 248], [768, 248], [768, 410], [400, 410], [400, 374]], true, false,
        label(600, 410, 'Repeated fault: backoff + budget', '重复故障：退避 + 恢复预算'))],
    legend: t('L1/W1: old Pod UIDs · L2/W2: replacement UIDs · Instance 0 identity stays', 'L1/W1：旧 Pod UID · L2/W2：新 Pod UID · 实例 0 的身份保持'),
  },
  inplace: {
    title: t('single-engine: update image and retain placement', 'single-engine：更新镜像与复用节点'),
    description: t('A supported image update keeps Pod UID U1 and restarts containers. Recreating the Pod creates UID U2; Preferred may use another node, while Required waits for the historical node.',
      '支持的镜像更新保留 Pod UID U1 并重启容器；重建产生 UID U2，Preferred 可换节点，Required 等待历史节点。'),
    height: 460,
    groups: [group(24, 80, 360, 318, 'Supported in-place image update', '支持的原地镜像更新'),
      group(416, 80, 360, 318, 'Recreate and prefer historical node', '重建 Pod 后优先历史节点'),
      group(36, 136, 336, 152, 'Node A · same Pod', 'Node A · 同一个 Pod'),
      group(428, 136, 336, 152, 'Node A · if available', 'Node A · 节点可用时优先复用')],
    nodes: [
      { ...node('v1', 44, 190, 144, 86, 'Image v1\nPod UID U1\nNode A', '镜像 v1\nPod UID U1\nNode A'), glyph: 'pod' },
      { ...node('v2', 232, 190, 132, 86, 'Image v2\nPod UID U1\nNode A', '镜像 v2\nPod UID U1\nNode A', 'success'), glyph: 'pod', state: 'changed' },
      node('identity', 44, 302, 320, 72, 'Pod UID: U1 → U1\nNode A → Node A', 'Pod UID：U1 → U1\nNode A → Node A'),
      { ...node('old', 436, 190, 140, 86, 'Old Pod\nUID U1\nNode A', '旧 Pod\nUID U1\nNode A'), glyph: 'pod' },
      { ...node('new', 616, 190, 140, 86, 'New Pod · UID U2\nPrefer Node A', '新 Pod · UID U2\n优先 Node A'), glyph: 'pod', state: 'changed' },
      node('preferred', 436, 302, 140, 72, 'Preferred\nOther node\nallowed', 'Preferred\n允许其他节点', 'accent'),
      node('required', 616, 302, 140, 72, 'Required\nWait for\nNode A', 'Required\n等待 Node A', 'warning'),
    ],
    edges: [edge([[188, 233], [232, 233]], false, false, label(204, 130, 'Restart container', '重启容器')),
      edge([[576, 233], [616, 233]]),
      edge([[686, 276], [686, 286], [506, 286], [506, 302]]),
      edge([[714, 276], [714, 302]])],
    legend: t('U1 / U2: different Pod UIDs · Placement options apply if Node A is unavailable', 'U1 / U2：不同 Pod UID · Node A 不可用时按调度策略处理'),
  },
  retire: {
    title: t('single-engine: retire identity 1 and add 3', 'single-engine：下线身份 1，新增身份 3'),
    description: t('Three stages: start with Stateful instances 0, 1, 2; exclude 1 and scale down to two; after commitment, drain and device release, scale to three with identities 0, 2, 3.',
      '三个阶段：初始 Stateful 实例为 0、1、2；排除 1 并缩容为两个实例；确认目标提交、排空和设备释放后，再扩为 0、2、3。'),
    height: 480,
    groups: [
      group(24, 80, 224, 326, '1 · Start with 3', '阶段 1：初始为 3'),
      group(288, 80, 224, 326, '2 · Scale down to 2', '阶段 2：缩容为 2'),
      group(552, 80, 224, 326, '3 · Scale up to 3', '阶段 3：扩容为 3'),
    ],
    nodes: [
      { ...node('initial', 36, 142, 200, 156, 'RBG replicas: 3\nNo excluded identities', 'RBG replicas: 3\n无排除项'),
        tokens: [0, 1, 2].map(ordinal => ({ ordinal, state: 'retained' as const })) },
      node('initial-config', 36, 324, 200, 64, 'RIS replicas: 3\nNo committed skip ordinals', 'RIS replicas: 3\n无已提交排除项'),
      { ...node('target', 300, 142, 200, 156, 'RBG replicas: 2\nExclude identity 1', 'RBG replicas: 2\n排除身份 1', 'warning'),
        tokens: [0, 1, 2].map(ordinal => ({ ordinal, state: ordinal === 1 ? 'excluded' as const : 'retained' as const })) },
      node('commit', 300, 324, 200, 64, 'RIS replicas: 2\ncommitted-skip-ordinals: 1', 'RIS replicas: 2\ncommitted-skip-ordinals: 1'),
      { ...node('expand', 564, 142, 200, 156, 'RBG replicas: 3\nKeep excluding identity 1', 'RBG replicas: 3\n继续排除身份 1', 'success'),
        tokens: [0, 1, 2, 3].map(ordinal => ({ ordinal, state: ordinal === 1 ? 'excluded' as const : ordinal === 3 ? 'added' as const : 'retained' as const })) },
      node('expanded-config', 564, 324, 200, 64, 'RIS replicas: 3\ncommitted-skip-ordinals: 1', 'RIS replicas: 3\ncommitted-skip-ordinals: 1'),
    ],
    edges: [edge([[248, 243], [288, 243]]), edge([[512, 243], [552, 243]])],
    legend: t('Arrows: next stage · Numbers: instance identities · Before scaling up: confirm drain and device release',
      '箭头：阶段推进 · 数字：实例身份 · 再扩容前确认排空与设备释放'),
  },
  canary: {
    title: t('single-engine: canary instance 3 first', 'single-engine：先灰度更新实例 3'),
    description: t('For sorted instance identities 0, 2, 3, partition 2 allows only instance 3 to update; partition 1 allows 2 and 3; partition 0 allows all.',
      '对排序后的实例身份 0、2、3，partition 2 仅允许 3 更新，partition 1 允许 2、3 更新，partition 0 允许全部更新。'),
    height: 512,
    groups: [group(16, 116, 760, 112, '', '')],
    headers: [label(114, 94, 'Configuration', '配置'),
      ...[0, 1, 2].map(position => label(318 + position * 180, 94, `Position ${position + 1}`, `第 ${position + 1} 位`))],
    boundaries: [2, 1].map((partition, row) => ({ x: 226 + partition * 180, y: 122 + row * 112, height: 100 })),
    nodes: [2, 1, 0].flatMap((partition, row) => {
      const y = 132 + row * 112;
      return [node(`partition-${partition}`, 24, y, 180, 80,
        `partition: ${partition}${row ? '' : '\nCurrent configuration'}`, `partition: ${partition}${row ? '' : '\n本页配置'}`, row ? 'neutral' : 'accent'),
        ...[0, 2, 3].map((ordinal, position) => {
          const eligible = position >= partition;
          return node(`p${partition}-i${ordinal}`, 236 + position * 180, y, 164, 80,
            `Instance ${ordinal}\n${eligible ? 'Eligible to update' : 'Retain configuration'}`,
            `实例 ${ordinal}\n${eligible ? '允许更新' : '保留配置'}`,
            eligible ? 'success' : 'neutral');
        })];
    }),
    edges: [],
    legend: t('Divider: partition · Color: eligible, not necessarily updated · Position ≠ identity', '虚线：partition 分界 · 着色：允许更新，不表示已完成 · 排序位置不等于实例身份'),
  },
  warmup: {
    title: t('Warmup prepares the model path before engine startup', 'Warmup 在引擎启动前准备模型路径'),
    description: t('Warmup copies weights from shared storage to selected nodes. Engines on successfully prepared nodes mount the same host path, then load the model and initialize communication.',
      'Warmup 将共享存储权重复制到目标节点；引擎在成功预热的节点挂载相同主机路径，随后加载模型并初始化通信。'),
    height: 440,
    groups: [
      group(280, 80, 496, 284, 'Each successfully prepared node', '每个成功预热的节点'),
      group(24, 124, 224, 224, 'Before deployment', '部署前准备'),
      group(296, 124, 216, 224, 'Local model files', '权重复制到本地'),
      group(552, 124, 208, 224, 'Start the engine', '启动推理引擎'),
    ],
    nodes: [
      node('source', 36, 168, 200, 66, 'Shared model storage\nmodels-source PVC', '共享模型存储\nmodels-source PVC'),
      node('warmup', 36, 274, 200, 60, 'Warmup · targetNodes\nCopy and sync', 'Warmup · targetNodes\n复制并同步', 'accent'),
      { ...node('weights', 308, 192, 192, 114, 'Local weights\n/var/lib/rbg-models/\nmodel-v1', '节点本地权重\n/var/lib/rbg-models/\nmodel-v1'), glyph: 'file' },
      { ...node('engine', 564, 168, 184, 92, 'Engine Pod\nhostPath → /models\n--model-path\n/models/model-v1', '引擎 Pod\nhostPath → /models\n--model-path\n/models/model-v1', 'accent'), glyph: 'pod' },
      node('initialize', 564, 288, 184, 48, 'Load model\nInitialize communication', '加载模型\n初始化通信'),
    ],
    edges: [edge([[136, 234], [136, 274]]),
      edge([[236, 304], [264, 304], [264, 249], [308, 249]]),
      edge([[500, 249], [532, 249], [532, 214], [564, 214]]),
      edge([[656, 260], [656, 288]])],
    legend: t('Placement and host paths must match · Warmup does not replace model loading', '调度位置与主机路径必须匹配 · Warmup 不代替模型加载'),
  },
  scaling: {
    title: t('Coordinated scale-out compares relative progress', '协同扩容比较各角色的相对进度'),
    description: t('With targets Prefill 6 and Decode 3, ready stages 2/1, 4/2, 6/3 illustrate equal progress. CoordinatedPolicy bounds skew and OrderReady waits for each batch.',
      '以 Prefill 6、Decode 3 为目标，已就绪 2/1、4/2、6/3 表示相同进度；CoordinatedPolicy 限制进度差，OrderReady 等待每批就绪。'),
    height: 508,
    groups: [],
    nodes: [
      ...[1, 2, 3].map((stage, index): DiagramNode => ({
        ...node(`stage-${stage}`, 24 + index * 262, 104, 228, 190,
          ['Initial ready', 'Intermediate ready', 'Target reached'][index], ['初始就绪', '中间就绪', '达到目标'][index], 'accent'),
        capacity: [{ role: 'Prefill', ready: stage * 2, target: 6 }, { role: 'Decode', ready: stage, target: 3 }],
      })),
      node('policy', 230, 370, 340, 64, 'CoordinatedPolicy\nmaxSkew + OrderReady', 'CoordinatedPolicy\nmaxSkew + OrderReady'),
    ],
    edges: [edge([[252, 199], [286, 199]]), edge([[514, 199], [548, 199]]),
      edge([[400, 370], [400, 294]], true, false, label(400, 332, 'Bound skew / wait for readiness', '限制进度差 / 等待就绪'))],
    legend: t('An illustrative sequence, not an exact 2:1 guarantee at every instant', '这是示例路径，不保证每个时刻都严格为 2:1'),
  },
  mooncake: {
    title: t('Mooncake metadata and shared cache paths', 'Mooncake 元数据与共享缓存路径'),
    description: t('One Master manages metadata. Three Stores contribute 10 GB segments. Two SGLang HiCache engines locate objects through Master and exchange cache data with the Store pool.',
      '一个 Master 管理元数据，三个 Store 各贡献 10 GB 内存段；两个 SGLang HiCache 引擎查询 Master，并与 Store 内存池交换缓存数据。'),
    height: 640,
    groups: [group(24, 216, 752, 144, 'Store memory pool · TCP', 'Store 内存池 · TCP'),
      group(24, 416, 752, 144, 'cache-engine · 2 instances', 'cache-engine · 2 个实例')],
    nodes: [
      node('master', 270, 80, 260, 84, 'Master · 1 instance\nRPC 50051\nHTTP metadata 8080', 'Master · 1 个实例\nRPC 50051\nHTTP 元数据 8080'),
      ...[0, 1, 2].map(index => node(`store-${index}`, 52 + index * 246, 260, 204, 76,
        `Store ${index}\n10 GB segment`, `Store ${index}\n10 GB 内存段`, 'accent')),
      ...[0, 1].map(index => node(`engine-${index}`, 80 + index * 368, 460, 272, 76,
        `Engine instance ${index}\nSGLang HiCache`, `引擎实例 ${index}\nSGLang HiCache`, 'accent')),
    ],
    edges: [
      edge([[400, 216], [400, 164]], true, false, label(488, 190, 'Registration / metadata', '注册 / 元数据')),
      edge([[80, 498], [12, 498], [12, 122], [270, 122]], true, false, label(148, 106, 'Metadata lookup', '查询元数据')),
      edge([[216, 416], [216, 360]], false, true, label(216, 398, 'Cache I/O', '读写缓存')),
      edge([[584, 416], [584, 360]], false, true, label(584, 398, 'Cache I/O', '读写缓存')),
    ],
    legend: t('Dashed: metadata · Solid ↔: cache data · About 30 GB raw Store capacity', '虚线：元数据 · 双向实线：缓存数据 · Store 原始容量约 30 GB'),
  },
} satisfies Record<string, Diagram>;

export type BestPracticeDiagramKind = keyof typeof diagrams;
export const bestPracticeDiagrams = Object.fromEntries(
  Object.entries(diagrams).map(([kind, diagram]) => [kind, compactDiagram(diagram)]),
) as Record<BestPracticeDiagramKind, Diagram>;
