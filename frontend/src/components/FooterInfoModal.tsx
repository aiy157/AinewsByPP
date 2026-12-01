import React, { useEffect, useRef } from 'react';
import {
  AlertTriangle,
  BookOpen,
  ExternalLink,
  Newspaper,
  ShieldCheck,
  X,
} from 'lucide-react';

export type FooterInfoTab = 'about' | 'methodology' | 'corrections';

interface FooterInfoModalProps {
  activeSection: FooterInfoTab | null;
  onClose: () => void;
  onSwitchSection: (section: FooterInfoTab) => void;
}

const SECTION_TABS: Array<{ id: FooterInfoTab; label: string }> = [
  { id: 'about', label: 'เกี่ยวกับ AINEWS' },
  { id: 'methodology', label: 'แหล่งข่าว & เกณฑ์ตรวจสอบ' },
  { id: 'corrections', label: 'แจ้งแก้ไข / ติดต่อ' },
];

export const FooterInfoModal: React.FC<FooterInfoModalProps> = ({
  activeSection,
  onClose,
  onSwitchSection,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!activeSection) return;
    dialogRef.current?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [activeSection, onClose]);

  if (!activeSection) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="ข้อมูลความโปร่งใสและแนวทางการจัดทำข่าว AINEWS"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/60 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="animate-modal-reveal w-full max-w-2xl max-h-[88dvh] flex flex-col rounded-xl bg-surface border border-rule shadow-2xl overflow-hidden focus:outline-none"
      >
        {/* Header */}
        <div className="px-4 sm:px-6 py-3 border-b border-rule flex items-center justify-between gap-2 bg-surface">
          <div className="flex flex-wrap items-center gap-1.5">
            {SECTION_TABS.map((tab) => {
              const active = activeSection === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onSwitchSection(tab.id)}
                  className={`h-9 sm:h-8 px-3 rounded-md text-xs font-semibold transition-colors ${
                    active
                      ? 'bg-ink-primary text-canvas'
                      : 'text-ink-secondary hover:bg-subtle hover:text-ink-primary'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="ปิดหน้าต่างข้อมูล"
            className="inline-flex items-center justify-center w-9 h-9 sm:w-8 sm:h-8 rounded-md text-ink-muted hover:text-ink-primary hover:bg-subtle transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="editorial-scroll overflow-y-auto px-5 sm:px-7 py-6 space-y-5 text-sm text-ink-secondary leading-relaxed">
          {activeSection === 'about' && (
            <>
              <div className="space-y-2">
                <h2 className="font-heading text-lg font-bold text-ink-primary">
                  เกี่ยวกับ AINEWS
                </h2>
                <p>
                  AINEWS คือวารสารวิเคราะห์และสรุปข่าววงการ AI ภาษาไทยที่อัปเดตอัตโนมัติทุกเช้า
                  โดยรวบรวมประกาศทางการจากห้องปฏิบัติการ AI งานวิจัยใหม่ สื่อเทคโนโลยีชั้นนำ
                  และสัญญาณจากคอมมูนิตี้นักพัฒนา มาจัดโครงสร้างให้อ่านง่ายและตรวจสอบลิงก์ต้นทางได้ทุกชิ้น
                </p>
              </div>
              <div className="p-4 rounded-lg border border-rule bg-canvas/70 space-y-1.5 text-xs">
                <p className="font-semibold text-ink-primary">
                  ความโปร่งใสในการใช้ AI ช่วยสรุปข่าว
                </p>
                <p>
                  บทความสรุปภาษาไทยจัดทำด้วยระบบสกัดข้อเท็จจริงและเรียบเรียงด้วย AI โดยยึดกฎห้ามแต่งเติมข้อมูลนอกเหนือจากแหล่งอ้างอิงที่แนบไว้ท้ายบทความทุกชิ้น
                  และแยกวันที่/สัปดาห์ตามวันเผยแพร่จริงในโซนเวลาประเทศไทย (UTC+7)
                </p>
              </div>
            </>
          )}

          {activeSection === 'methodology' && (
            <>
              <div className="space-y-2">
                <h2 className="font-heading text-lg font-bold text-ink-primary">
                  แหล่งข่าวและเกณฑ์ป้ายความน่าเชื่อถือ
                </h2>
                <p>
                  ข่าวทุกชิ้นบน AINEWS ถูกติดป้ายระดับแหล่งที่มาตามหลักฐานจริงเพื่อไม่ให้ผู้อ่านสับสนระหว่างประกาศทางการ งานวิจัยพรีปรินต์ และข่าวลือ:
                </p>
              </div>

              <div className="space-y-3 text-xs">
                <div className="p-3.5 rounded-lg border border-rule bg-canvas/60 flex items-start gap-3">
                  <ShieldCheck className="w-4 h-4 text-verified shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold text-ink-primary">ยืนยันทางการ</p>
                    <p className="mt-0.5">
                      อ้างอิงโดยตรงจากบล็อกทางการหรือประกาศของบริษัท/หน่วยงาน เช่น OpenAI, Anthropic, Google DeepMind, Meta AI, Hugging Face, NVIDIA
                    </p>
                  </div>
                </div>

                <div className="p-3.5 rounded-lg border border-rule bg-canvas/60 flex items-start gap-3">
                  <BookOpen className="w-4 h-4 text-editorial shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold text-ink-primary">
                      พรีปรินต์ ArXiv · ยังไม่ผ่าน Peer Review
                    </p>
                    <p className="mt-0.5">
                      สรุปจากเอกสารวิจัยต้นฉบับบน ArXiv (cs.AI, cs.CL, cs.LG) เผยแพร่โดยผู้วิจัยโดยตรงและอาจยังไม่ผ่านกระบวนการตรวจสอบโดยผู้เชี่ยวชาญ
                    </p>
                  </div>
                </div>

                <div className="p-3.5 rounded-lg border border-rule bg-canvas/60 flex items-start gap-3">
                  <Newspaper className="w-4 h-4 text-ink-secondary shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold text-ink-primary">
                      รายงานจากสื่อเทคโนโลยี / สื่อหลายสำนัก
                    </p>
                    <p className="mt-0.5">
                      รายงานจากสื่อเทคโนโลยีชั้นนำ เช่น TechCrunch, The Verge, Ars Technica, VentureBeat, MIT Technology Review, Blognone (หากอ้างแหล่งข่าวนิรนามจะติดป้าย “สื่อรายงาน · รอยืนยัน”)
                    </p>
                  </div>
                </div>

                <div className="p-3.5 rounded-lg border border-rumor-border/70 bg-rumor-surface flex items-start gap-3">
                  <AlertTriangle className="w-4 h-4 text-rumor shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold text-rumor">
                      Rumor Radar · ยังไม่ยืนยันทางการ
                    </p>
                    <p className="mt-0.5">
                      แยกคอลัมน์เด็ดขาดสำหรับเบาะแสและข่าวลือจาก Hacker News, Lobste.rs และคอมมูนิตี้นักพัฒนา AI
                    </p>
                  </div>
                </div>
              </div>
            </>
          )}

          {activeSection === 'corrections' && (
            <>
              <div className="space-y-2">
                <h2 className="font-heading text-lg font-bold text-ink-primary">
                  แจ้งแก้ไขข้อมูลหรือเสนอแนะแหล่งข่าว
                </h2>
                <p>
                  หากพบตัวเลข พาดหัว การจัดหมวดหมู่ หรือลิงก์อ้างอิงที่คลาดเคลื่อน สามารถแจ้งทีมดูแลโครงการได้ทันทีพร้อมระบุลิงก์บทความ (`?news=...`) และแหล่งอ้างอิงที่ถูกต้อง
                </p>
              </div>
              <div className="p-4 rounded-lg border border-rule bg-canvas/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-xs space-y-1">
                  <p className="font-semibold text-ink-primary">
                    ช่องทางรับแจ้งปัญหาและข้อเสนอแนะ (GitHub Issues)
                  </p>
                  <p className="text-ink-muted">
                    เปิด Issue เพื่อแจ้งแก้ข่าว แจ้งบั๊ก หรือเสนอเพิ่มฟีดแหล่งข่าวใหม่
                  </p>
                </div>
                <a
                  href="https://github.com/aiy157/AinewsByPP/issues"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 h-10 sm:h-9 px-4 rounded-md bg-ink-primary text-canvas text-xs font-semibold hover:opacity-90 transition-opacity shrink-0"
                >
                  <span>แจ้งแก้ไขบน GitHub</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
