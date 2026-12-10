import React, { useState, useEffect } from 'react';
import { useScrollAnimation } from '@site/src/hooks/useScrollAnimation';
import { useIsZh } from '@site/src/hooks/useIsZh';

const architectureSlides = [
  {
    id: 1,
    title: 'Auto Discovery',
    titleZh: '自动发现',
    description: 'RBG automatically discovers and registers role endpoints, enabling seamless service discovery and communication.',
    descriptionZh: 'RBG 自动发现并注册角色端点，实现无缝的服务发现与通信。',
    image: '/img/discovery.png',
    alt: 'Auto Discovery Architecture',
  },
  {
    id: 2,
    title: 'Inplace Update',
    titleZh: '原地更新',
    description: 'Efficient inplace update mechanism that minimizes disruption during configuration changes without recreating entire role groups.',
    descriptionZh: '高效的原地更新机制，在配置变更时最大程度减少干扰，无需重建整个角色组。',
    image: '/img/inplace-update.png',
    alt: 'Inplace Update Architecture',
  },
  {
    id: 3,
    title: 'Pre-Warmup',
    titleZh: '预热机制',
    description: 'Pre-warmup mechanism for faster service initialization. Roles can be pre-provisioned and warmed up before serving requests.',
    descriptionZh: '通过预热机制加速服务初始化。角色可以在承接请求前预先创建并完成预热。',
    image: '/img/prewarmup.png',
    alt: 'Pre-Warmup Architecture',
  },
  {
    id: 4,
    title: 'Independent Role Scaling',
    titleZh: '角色独立伸缩',
    description: 'Each role can scale independently based on its own metrics. Flexible HPA integration for per-role autoscaling policies.',
    descriptionZh: '每个角色都可以基于自身指标独立伸缩，并可通过 HPA 灵活配置角色级弹性策略。',
    image: '/img/role-scaling.png',
    alt: 'Independent Role Scaling Architecture',
  },
];

export default function ArchitectureCarousel(): JSX.Element {
  const zh = useIsZh();
  const [currentSlide, setCurrentSlide] = useState(0);
  const [isAutoPlaying, setIsAutoPlaying] = useState(true);
  const [sectionRef, isVisible] = useScrollAnimation<HTMLDivElement>();

  // Auto-advance slides
  useEffect(() => {
    if (!isAutoPlaying || !isVisible) return;

    const timer = setInterval(() => {
      setCurrentSlide((prev) => (prev + 1) % architectureSlides.length);
    }, 5000);

    return () => clearInterval(timer);
  }, [isAutoPlaying, isVisible]);

  const goToSlide = (index: number) => {
    setCurrentSlide(index);
    setIsAutoPlaying(false);
  };

  const nextSlide = () => {
    setCurrentSlide((prev) => (prev + 1) % architectureSlides.length);
    setIsAutoPlaying(false);
  };

  const prevSlide = () => {
    setCurrentSlide((prev) => (prev - 1 + architectureSlides.length) % architectureSlides.length);
    setIsAutoPlaying(false);
  };

  const current = architectureSlides[currentSlide];

  return (
    <section
      ref={sectionRef}
      className={`section-white homepage-section section-animate circuit-pattern ${isVisible ? 'animate-in' : ''}`}>
      <div className="container">
        <div className="carousel-header">
          <h2 className="section-header-tech">{zh ? '工作原理' : 'How It Works'}</h2>
          <p className="carousel-description">
            {zh
              ? 'RBG 将推理服务视为一个协同运作的整体，统一管理角色、依赖关系和拓扑。'
              : 'RBG treats your inference service as a coordinated organism, managing roles, dependencies, and topology as a single unit.'}
          </p>
        </div>

        <div className="carousel-container">
          <button
            className="carousel-nav carousel-nav-prev"
            onClick={prevSlide}
            aria-label={zh ? '上一页' : 'Previous slide'}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M15 19l-7-7 7-7" />
            </svg>
          </button>

          <div className="carousel-slide-container">
            <div className="carousel-slide active">
              <div className="slide-content">
                <div className="slide-title-container">
                  <span className="slide-number">0{current.id}</span>
                  <h3 className="slide-title">{zh ? current.titleZh : current.title}</h3>
                </div>
                <p className="slide-description">{zh ? current.descriptionZh : current.description}</p>

                <img
                  src={current.image}
                  alt={current.alt}
                  className="slide-image card-3d"
                />
              </div>
            </div>
          </div>

          <button
            className="carousel-nav carousel-nav-next"
            onClick={nextSlide}
            aria-label={zh ? '下一页' : 'Next slide'}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M9 5l7 7-7 7" />
            </svg>
          </button>
        </div>

        {/* Slide indicators */}
        <div className="carousel-indicators">
          {architectureSlides.map((slide, index) => (
            <button
              key={slide.id}
              className={`carousel-indicator ${index === currentSlide ? 'active' : ''}`}
              onClick={() => goToSlide(index)}
              aria-label={zh ? `跳转到第 ${index + 1} 页` : `Go to slide ${index + 1}`}>
              <span className="indicator-label">{zh ? slide.titleZh : slide.title}</span>
            </button>
          ))}
        </div>

        {/* Auto-play toggle */}
        <button
          className={`carousel-autoplay-toggle ${isAutoPlaying ? 'playing' : ''}`}
          onClick={() => setIsAutoPlaying(!isAutoPlaying)}>
          {isAutoPlaying ? (
            <svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20">
              <path d="M6 4h4v16H6V4zm8 0h4v16h-4V4z" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20">
              <path d="M8 5v14l11-7z" />
            </svg>
          )}
        </button>
      </div>
    </section>
  );
}
