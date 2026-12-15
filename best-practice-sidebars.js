/** @type {import('@docusaurus/plugin-content-docs').SidebarsConfig} */
const sidebars = {
  bestPracticeSidebar: [
    'index',
    {
      type: 'category',
      label: 'Workload Organization',
      collapsed: false,
      items: ['standalone', 'multi-node', 'pd-discovery'],
    },
    {
      type: 'category',
      label: 'Operations and Recovery',
      collapsed: false,
      items: [
        'coordination',
        'recovery',
        'inplace-update',
        'runtime-hooks',
        'selective-retirement',
        'canary-update',
        'rollback',
      ],
    },
    {
      type: 'category',
      label: 'Startup and Capacity',
      collapsed: false,
      items: ['warmup', 'dynamic-port', 'scaling', 'mooncake'],
    },
    'validation',
  ],
};

export default sidebars;
