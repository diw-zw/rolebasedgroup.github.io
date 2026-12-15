import React, { useId } from 'react';
import { useIsZh } from '@site/src/hooks/useIsZh';
import { bestPracticeDiagrams, type BestPracticeDiagramKind, type Diagram, type DiagramNode, type LocalizedText } from './bestPracticeDiagrams';
import styles from './BestPracticeDiagram.module.css';

function textWidth(text: string): number {
  return Array.from(text).reduce((width, char) => width + (/[^\x00-\x7F]/.test(char) ? 1 : 0.6), 0);
}

function Glyph({ kind, x, y, fault = false }: { kind: DiagramNode['glyph']; x: number; y: number; fault?: boolean }): JSX.Element {
  return (
    <g transform={`translate(${x} ${y})`} aria-hidden="true" className={styles.glyph}>
      {kind === 'pod' && <path d="M 0 4 L 7 0 L 14 4 L 14 13 L 7 17 L 0 13 Z M 0 4 L 7 8 L 14 4 M 7 8 L 7 17" />}
      {kind === 'file' && <path d="M 0 0 H 9 L 14 5 V 18 H 0 Z M 9 0 V 5 H 14 M 3 9 H 11 M 3 13 H 11" />}
      {kind === 'signal' && <path d="M 2 18 V 0 H 14 V 10 H 2" />}
      {kind === 'device' && <path d="M 2 3 H 12 V 14 H 2 Z M 5 0 V 3 M 9 0 V 3 M 5 14 V 17 M 9 14 V 17 M 0 6 H 2 M 0 11 H 2 M 12 6 H 14 M 12 11 H 14" />}
      {fault && <path d="M -1 2 L 15 16 M 15 2 L -1 16" className={styles.faultMark} />}
    </g>
  );
}

export default function BestPracticeDiagram({ kind }: { kind: BestPracticeDiagramKind }): JSX.Element {
  const zh = useIsZh();
  const id = `bp-${useId().replace(/:/g, '')}`;
  const diagram: Diagram = bestPracticeDiagrams[kind];
  const channels = Array.from(new Set(diagram.edges.flatMap(edge => edge.channel ? [edge.channel] : [])));
  const localize = (value: LocalizedText) => zh ? value.zh : value.en;

  return (
    <figure className={styles.figure} data-diagram-kind={kind}>
      <div className={styles.viewport} role="region" tabIndex={0}
        aria-label={localize(diagram.title)}>
        <svg className={`${styles.canvas} ${kind === 'runtime-comparison' ? styles.comparison : ''}`} viewBox={`0 0 800 ${diagram.height}`}
          xmlns="http://www.w3.org/2000/svg" role="img"
          aria-labelledby={`${id}-title ${id}-description`}>
          <title id={`${id}-title`}>{localize(diagram.title)}</title>
          <desc id={`${id}-description`}>{localize(diagram.description)}</desc>
          <defs>
            <marker id={`${id}-arrow`} viewBox="0 0 10 10" refX="9" refY="5"
              markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
              <path d="M 1 1 L 9 5 L 1 9 Z" className={styles.arrow} />
            </marker>
            {channels.map(channel => (
              <marker key={channel} id={`${id}-arrow-${channel}`} viewBox="0 0 10 10" refX="9" refY="5"
                markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
                <path d="M 1 1 L 9 5 L 1 9 Z" className={styles[`${channel}Arrow`]} />
              </marker>
            ))}
          </defs>
          <rect width="800" height={diagram.height} rx="14" className={styles.background} />
          <text x="24" y="35" className={styles.title}>{localize(diagram.title)}</text>
          {diagram.groups.map((group, index) => (
            <g key={index}>
              <rect x={group.x} y={group.y} width={group.width} height={group.height}
                rx="8" className={styles.group}
                strokeDasharray={diagram.groups.some(other => other !== group
                  && other.x >= group.x && other.y >= group.y
                  && other.x + other.width <= group.x + group.width
                  && other.y + other.height <= group.y + group.height) ? '5 4' : undefined} />
              <text x={group.x + 16} y={group.y + 28} className={styles.groupTitle}>
                {localize(group.title)}
              </text>
            </g>
          ))}
          {diagram.headers?.map((header, index) => (
            <text key={index} x={header.x} y={header.y} textAnchor="middle" className={styles.groupTitle}>
              {localize(header.text)}
            </text>
          ))}
          {diagram.edges.map((edge, index) => (
            <path key={index} d={edge.points.map(([x, y], point) => `${point ? 'L' : 'M'} ${x} ${y}`).join(' ')}
              className={`${styles.edge} ${edge.dashed ? styles.dashed : ''} ${edge.channel ? styles[edge.channel] : ''}`}
              data-channel={edge.channel}
              markerEnd={`url(#${id}-arrow${edge.channel ? `-${edge.channel}` : ''})`}
              markerStart={edge.both ? `url(#${id}-arrow${edge.channel ? `-${edge.channel}` : ''})` : undefined} />
          ))}
          {diagram.nodes.map(node => {
            const lines = localize(node.text).split('\n');
            const sideGlyph = node.glyph && !node.badge;
            const textSpace = node.width - (sideGlyph ? 48 : 24);
            const titleSize = Math.min(14, textSpace / Math.max(1, textWidth(lines[0])));
            const detailSize = Math.min(12.5, textSpace / Math.max(1, ...lines.slice(1).map(textWidth)));
            const structured = node.tokens || node.capacity || node.facets;
            const center = structured ? node.y + 24 + (lines.length - 1) * 9
              : node.y + node.height / 2 + (node.badge ? 12 : 0) - (node.resources ? 22 : 0) - (node.progress === undefined ? 0 : 10);
            const resourceCount = node.resources ?? 0;
            const resourceWidth = resourceCount
              ? Math.min(18, (node.width - 28 - (resourceCount - 1) * 4) / resourceCount) : 0;
            const resourceX = node.x + (node.width - resourceCount * resourceWidth - Math.max(0, resourceCount - 1) * 4) / 2;
            const badge = node.badge && localize(node.badge);
            const badgeWidth = badge ? textWidth(badge) * 10 + 16 : 0;
            return (
              <g key={node.id} data-node={node.id} data-state={node.state}>
                <rect x={node.x} y={node.y} width={node.width} height={node.height} rx="6"
                  className={`${styles.node} ${styles[node.tone]} ${node.state ? styles[node.state] : ''}`} />
                {node.glyph && <Glyph kind={node.glyph} x={node.x + 12}
                  y={node.badge ? node.y + 9 : center - 8} fault={node.state === 'fault'} />}
                {badge && (
                  <g>
                    <rect x={node.x + node.width - badgeWidth - 10} y={node.y + 8}
                      width={badgeWidth} height="17" rx="4" className={`${styles.stateBadge} ${styles[node.tone]}`} />
                    <text x={node.x + node.width - badgeWidth / 2 - 10} y={node.y + 16.5}
                      textAnchor="middle" dominantBaseline="middle" className={styles.badgeText}>{badge}</text>
                  </g>
                )}
                <text textAnchor="middle" dominantBaseline="middle" className={styles.nodeText}>
                  {lines.map((line, index) => (
                    <tspan key={index} x={node.x + node.width / 2 + (sideGlyph ? 10 : 0)}
                      y={center + (index - (lines.length - 1) / 2) * 18}
                      fontSize={index === 0 ? titleSize : detailSize}
                      fontWeight={index === 0 ? 650 : 400}>{line}</tspan>
                  ))}
                </text>
                {node.resources !== undefined && (
                  <g>
                    {Array.from({ length: resourceCount }, (_, index) => (
                      <rect key={index} x={resourceX + index * (resourceWidth + 4)}
                        y={node.y + node.height - 38} width={resourceWidth}
                        height="12" rx="1" className={styles.resource} />
                    ))}
                    <text x={node.x + node.width / 2} y={node.y + node.height - 12}
                      textAnchor="middle" className={styles.resourceLabel}>GPU × {resourceCount}</text>
                  </g>
                )}
                {node.facets?.map((facet, index) => {
                  const width = (node.width - 36) / node.facets!.length;
                  const x = node.x + 12 + index * (width + 12);
                  const y = node.y + 64;
                  return (
                    <g key={index}>
                      <rect x={x} y={y} width={width} height="68" rx="4" className={styles.node} />
                      <Glyph kind={facet.glyph} x={x + width / 2 - 7} y={y + 7} />
                      <text textAnchor="middle" dominantBaseline="middle" className={styles.nodeText}>
                        {localize(facet.text).split('\n').map((line, lineIndex) => (
                          <tspan key={lineIndex} x={x + width / 2} y={y + 37 + lineIndex * 16}
                            fontSize={Math.min(12, (width - 12) / Math.max(1, textWidth(line)))}>{line}</tspan>
                        ))}
                      </text>
                    </g>
                  );
                })}
                {node.tokens?.map((token, index) => {
                  const width = (node.width - 24 - (node.tokens!.length - 1) * 6) / node.tokens!.length;
                  const x = node.x + 12 + index * (width + 6);
                  const y = node.y + node.height - 66;
                  const state = token.state === 'excluded' ? (zh ? '排除' : 'Skip')
                    : token.state === 'added' ? (zh ? '新增' : 'New') : (zh ? '保留' : 'Keep');
                  return (
                    <g key={token.ordinal} data-instance-ordinal={token.ordinal} data-state={token.state}>
                      <rect x={x} y={y} width={width} height="52" rx="4"
                        className={`${styles.instanceToken} ${styles[token.state]}`} />
                      {token.state === 'excluded' && <path d={`M ${x + width - 14} ${y + 5} l 8 8 m 0 -8 l -8 8`} className={styles.faultMark} />}
                      <text x={x + width / 2} y={y + 18} textAnchor="middle" dominantBaseline="middle"
                        className={styles.instanceOrdinal}>{token.ordinal}</text>
                      <text x={x + width / 2} y={y + 40} textAnchor="middle" dominantBaseline="middle"
                        className={styles.tokenState}>{state}</text>
                    </g>
                  );
                })}
                {node.capacity?.map((capacity, row) => {
                  const columns = Math.max(...node.capacity!.map(item => item.target));
                  const width = (node.width - 24 - (columns - 1) * 6) / columns;
                  const y = node.y + 62 + row * 56;
                  return (
                    <g key={capacity.role} data-capacity-role={capacity.role}>
                      <text x={node.x + 12} y={y} className={styles.capacityLabel}>{capacity.role}</text>
                      <text x={node.x + node.width - 12} y={y} textAnchor="end" className={styles.capacityLabel}>
                        {zh ? '就绪' : 'Ready'} {capacity.ready} / {capacity.target}
                      </text>
                      {Array.from({ length: capacity.target }, (_, index) => {
                        const x = node.x + 12 + index * (width + 6);
                        const ready = index < capacity.ready;
                        return (
                          <g key={index}>
                            <rect x={x} y={y + 12} width={width} height="20" rx="3"
                              className={`${styles.capacityCell} ${ready ? styles.capacityReady : styles.capacityWaiting}`} />
                            {ready && <text x={x + width / 2} y={y + 22} textAnchor="middle"
                              dominantBaseline="middle" className={styles.tokenState}>✓</text>}
                          </g>
                        );
                      })}
                    </g>
                  );
                })}
                {node.progress !== undefined && (
                  <g aria-hidden="true">
                    <rect x={node.x + 20} y={node.y + node.height - 24} width={node.width - 40}
                      height="7" rx="3.5" className={styles.progressTrack} />
                    <rect x={node.x + 20} y={node.y + node.height - 24}
                      width={(node.width - 40) * node.progress} height="7" rx="3.5" className={styles.progress} />
                  </g>
                )}
              </g>
            );
          })}
          {diagram.boundaries?.map((boundary, index) => (
            <line key={index} x1={boundary.x} x2={boundary.x} y1={boundary.y}
              y2={boundary.y + boundary.height} className={styles.partitionBoundary} />
          ))}
          {diagram.edges.filter(edge => edge.label).map((edge, index) => {
            const { x, y, text } = edge.label!;
            const value = localize(text);
            const width = textWidth(value) * 12 + 16;
            return (
              <g key={index}>
                <rect x={x - width / 2} y={y - 12} width={width} height="23" rx="5" className={styles.labelBackground} />
                <text x={x} y={y} textAnchor="middle" dominantBaseline="middle" className={styles.edgeLabel}>{value}</text>
              </g>
            );
          })}
          <line x1="24" x2="776" y1={diagram.height - 52} y2={diagram.height - 52} className={styles.divider} />
          <text x="24" y={diagram.height - 25} className={styles.legend}>{localize(diagram.legend)}</text>
        </svg>
      </div>
      <figcaption className={`${styles.scrollHint} ${kind === 'runtime-comparison' ? styles.comparisonHint : ''}`}>
        {zh ? '空间不足时可横向滚动查看完整图示。' : 'If space is limited, scroll horizontally to view the full diagram.'}
      </figcaption>
    </figure>
  );
}
