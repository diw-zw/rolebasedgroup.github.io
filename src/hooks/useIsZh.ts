import useDocusaurusContext from '@docusaurus/useDocusaurusContext';

export function useIsZh(): boolean {
  const { i18n } = useDocusaurusContext();
  return i18n.currentLocale.startsWith('zh');
}
