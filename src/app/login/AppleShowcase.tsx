'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import styles from './login.module.css';

type SlideItem = {
  file: string;
  tag: string;
  title: string;
  focal?: string;
};

const SLIDES: SlideItem[] = [
  {
    file: 'S03_01_TapThe_BCH_Doan.webp',
    tag: 'Đoàn Thanh niên Học viện',
    title: 'Tham quan Bảo tàng Phụ nữ Nam Bộ',
    focal: 'center 42%',
  },
  {
    file: 'D01_TapThe_LCD_ATTT_GiaoLuuD26.webp',
    tag: 'LCĐ Khoa An toàn Thông tin',
    title: 'Buổi giao lưu chào đón tân sinh viên khóa D26',
    focal: 'center 46%',
  },
  {
    file: 'D05_TapThe_NghichTrongLuc_BTC.webp',
    tag: 'Chương trình Nghịch Trọng Lực',
    title: 'Tập thể Ban tổ chức chương trình giao lưu sinh viên tại Hội trường',
    focal: 'center 50%',
  },
  {
    file: 'S20_01_TuyenDuong_SV5T_ChinhPhu.webp',
    tag: 'Đoàn Thanh niên Chính phủ',
    title: 'Lễ tổng kết Tuần lễ Tài năng Sinh viên Chính phủ năm 2026',
    focal: 'center 46%',
  },
  {
    file: 'D03_TapThe_CLB_Guitar_HoaNhipQuanXanh.webp',
    tag: 'CLB Guitar PTIT · CLB 37 Độ',
    title: 'Đêm giao lưu văn nghệ quân sự Hòa nhịp quân xanh',
    focal: 'center 68%',
  },
  {
    file: 'S05_01_DaiHoi_LCD_CNTT.webp',
    tag: 'LCĐ Khoa Công nghệ Thông tin',
    title: 'Đại hội Đại biểu Đoàn TNCS Hồ Chí Minh Khoa Công nghệ Thông tin',
    focal: 'center 48%',
  },
  {
    file: 'D02_TapThe_CLB_CMC_SignTheMoment.webp',
    tag: 'CLB Truyền thông C.MC',
    title: 'Hoạt động mừng Lễ tốt nghiệp Sign The Moment',
    focal: 'center 42%',
  },
  {
    file: 'S22_01_HoiThao_26_03.webp',
    tag: 'Hội thao 26/03',
    title: 'Hội thao sinh viên chào mừng Ngày thành lập Đoàn',
    focal: 'center 38%',
  },
  {
    file: 'D06_TapThe_CLB_ITMC_WorkshopReShape.webp',
    tag: 'CLB Đa phương tiện ITMC',
    title: 'Workshop thiết kế Branding & Packaging RE:SHAPE',
    focal: 'center 30%',
  },
  {
    file: 'D04_TapThe_CLB_Guitar_GiaoLuuCTV.webp',
    tag: 'CLB Guitar PTIT (PGC)',
    title: 'Chương trình giao lưu Cộng tác viên CLB Guitar PTIT',
    focal: 'center 46%',
  },
  {
    file: 'D07_TapThe_CLB_KetNoi_TriAn2011.webp',
    tag: 'CLB Tình nguyện Kết Nối',
    title: 'Hoạt động tri ân Ngày Nhà giáo Việt Nam 20/11',
    focal: 'center 54%',
  },
  {
    file: 'S13_02_MuaHeXanh_KrongNo_Anh.webp',
    tag: 'Chiến dịch Mùa hè xanh',
    title: 'Đội hình chiến sĩ tình nguyện Mùa hè xanh chuẩn bị quà tặng thiếu nhi',
    focal: 'center 48%',
  },
  {
    file: 'S03_02_HoatDong_CLB_Vovinam.webp',
    tag: 'CLB Vovinam PTIT',
    title: 'Đồng diễn võ nhạc CLB Vovinam Học viện',
    focal: 'center 36%',
  },
];

const INTERVAL_MS = 7000;

export default function AppleShowcase() {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const touchStartXRef = useRef<number | null>(null);

  const goPrev = useCallback(() => {
    setIndex((prev) => (prev - 1 + SLIDES.length) % SLIDES.length);
  }, []);

  const goNext = useCallback(() => {
    setIndex((prev) => (prev + 1) % SLIDES.length);
  }, []);

  // Autoplay timer resets cleanly whenever the user manually changes slides
  useEffect(() => {
    if (paused) return;
    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      setIndex((prev) => (prev + 1) % SLIDES.length);
    }, INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [paused, index]);

  // Keyboard arrow navigation on /login
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goPrev();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goNext();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goPrev, goNext]);

  const safeIndex = index % SLIDES.length;
  const current = SLIDES[safeIndex];
  const nextIndex = (safeIndex + 1) % SLIDES.length;

  const VISIBLE_DOTS = 6;
  const maxStart = Math.max(0, SLIDES.length - VISIBLE_DOTS);
  const windowStart = Math.max(0, Math.min(maxStart, safeIndex - 2));
  const visibleCount = Math.min(VISIBLE_DOTS, SLIDES.length);
  const dotIndices = Array.from({ length: visibleCount }, (_, offset) => windowStart + offset);
  const hasMoreLeft = windowStart > 0;
  const hasMoreRight = windowStart + visibleCount < SLIDES.length;

  return (
    <div
      className={styles.photoStage}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onTouchStart={(e) => {
        touchStartXRef.current = e.touches[0]?.clientX ?? null;
      }}
      onTouchEnd={(e) => {
        if (touchStartXRef.current === null) return;
        const endX = e.changedTouches[0]?.clientX ?? touchStartXRef.current;
        const deltaX = endX - touchStartXRef.current;
        touchStartXRef.current = null;
        if (Math.abs(deltaX) >= 42) {
          if (deltaX < 0) goNext();
          else goPrev();
        }
      }}
    >
      {SLIDES.map((slide, i) => {
        const isActive = i === safeIndex;
        const shouldLoad = isActive || i === nextIndex || i === 0;

        return (
          <div
            key={slide.file}
            className={`${styles.photoSlide} ${isActive ? styles.photoSlideActive : ''}`}
            aria-hidden={!isActive}
          >
            {shouldLoad && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={`/images/showcase/${slide.file}`}
                alt={slide.title}
                loading={i === 0 ? 'eager' : 'lazy'}
                decoding="async"
                className={styles.photoImg}
                style={slide.focal ? { objectPosition: slide.focal } : undefined}
              />
            )}
          </div>
        );
      })}

      <div className={styles.photoScrim} aria-hidden="true" />

      <div key={current.file} className={styles.photoCaption}>
        <span className={styles.photoTag}>{current.tag}</span>
        <span className={styles.photoTitle}>{current.title}</span>
      </div>

      <div className={styles.photoPager} role="group" aria-label="Điều hướng ảnh hoạt động">
        <button
          type="button"
          onClick={goPrev}
          className={styles.pagerChevron}
          aria-label="Ảnh trước"
        >
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </button>

        <div className={styles.pagerDots}>
          {dotIndices.map((slideIdx, offset) => {
            const isActive = slideIdx === safeIndex;
            const isEdgeSmall =
              !isActive &&
              ((offset === 0 && hasMoreLeft) ||
                (offset === visibleCount - 1 && hasMoreRight));

            return (
              <button
                key={SLIDES[slideIdx].file}
                type="button"
                onClick={() => setIndex(slideIdx)}
                className={`${styles.pagerDot} ${isActive ? styles.pagerDotActive : ''} ${
                  isEdgeSmall ? styles.pagerDotSmall : ''
                }`}
                aria-label={`Ảnh ${slideIdx + 1}: ${SLIDES[slideIdx].title}`}
                aria-current={isActive ? 'true' : undefined}
              />
            );
          })}
        </div>

        <button
          type="button"
          onClick={goNext}
          className={styles.pagerChevron}
          aria-label="Ảnh tiếp theo"
        >
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polyline points="9 18 15 12 9 6" />
          </svg>
        </button>
      </div>
    </div>
  );
}
