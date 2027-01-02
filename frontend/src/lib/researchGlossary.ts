import { NewsItem } from '../types/news';

export interface GlossaryEntry {
  id: string;
  term: string;
  explanationTh: string;
  pattern: RegExp;
  /** Higher priority surfaces more niche/harder jargon first when capping displayed terms */
  priority: number;
}

/**
 * Curated plain-Thai AI/ML research glossary for general readers opening
 * `benchmarks_testing` (ArXiv & technical research) briefings.
 * Only terms actually present in the current article are matched and displayed.
 */
export const RESEARCH_GLOSSARY: GlossaryEntry[] = [
  {
    id: 'kv-paging',
    term: 'KV Paging',
    explanationTh:
      'การแบ่งความจำชั่วคราวของโมเดลออกเป็นหน้าย่อยเหมือนระบบ RAM คอมพิวเตอร์ ช่วยจัดสรรพื้นที่การ์ดจอได้ยืดหยุ่นและไม่เปลืองความจำ',
    pattern: /\bkv[\s-]?paging\b/i,
    priority: 10,
  },
  {
    id: 'co-retrieval',
    term: 'Co-Retrieval',
    explanationTh:
      'การดึงข้อมูลหรือบล็อกความจำที่เกี่ยวข้องกันหลายชุดขึ้นมาพร้อมกันในคราวเดียว แทนการค้นหาทีละชิ้นเพื่อลดเวลารอ',
    pattern: /\bco[\s-]?retrieval\b/i,
    priority: 10,
  },
  {
    id: 'attention-logit',
    term: 'Attention Logit',
    explanationTh:
      'คะแนนดิบที่โมเดลคำนวณเพื่อชี้ว่าควรให้น้ำหนักหรือโฟกัสคำใดในบริบทมากที่สุดก่อนสร้างคำตอบ',
    pattern: /\battention\s+logits?\b/i,
    priority: 10,
  },
  {
    id: 'query-per-head',
    term: 'Query ในแต่ละหัว (Attention Head)',
    explanationTh:
      'ตัวแทนคำถามที่โมเดลใช้ค้นหาคำที่เกี่ยวข้องในข้อความ โดยแต่ละ "หัว" จะช่วยกันมองหาความสัมพันธ์คนละมุมมองพร้อมกัน',
    pattern: /(?:query\s*ในแต่ละหัว|\bmulti-?head\s+attention\b|\battention\s+heads?\b|\bq\/k\/v\b)/i,
    priority: 10,
  },
  {
    id: 'speculative-decoding',
    term: 'Speculative Decoding',
    explanationTh:
      'เทคนิคเร่งความเร็ว AI โดยให้โมเดลขนาดเล็กช่วยเดาคำตอบล่วงหน้าหลายคำ แล้วให้โมเดลใหญ่ตรวจยืนยันรวดเดียวโดยไม่เสียความแม่นยำ',
    pattern: /\bspeculative\s+decoding\b/i,
    priority: 10,
  },
  {
    id: 'cuda-graph',
    term: 'CUDA Graph',
    explanationTh:
      'การมัดรวมชุดคำสั่งประมวลผลบนการ์ดจอ NVIDIA ให้ทำงานต่อเนื่องเป็นก้อนเดียว ช่วยลดเวลาหน่วงที่ซีพียูต้องคอยส่งคำสั่งทีละขั้น',
    pattern: /\bcuda\s+graphs?\b/i,
    priority: 10,
  },
  {
    id: 'pauroc',
    term: 'pAUROC / AUROC',
    explanationTh:
      'ตัวชี้วัดความแม่นยำในการแยกแยะสิ่งถูกต้องออกจากสิ่งผิดปกติหรือความเสี่ยง (ยิ่งใกล้ 1 หรือ 100% ยิ่งแยกแยะได้แม่นยำ)',
    pattern: /\bp?auroc(?:@\d+)?\b/i,
    priority: 10,
  },
  {
    id: 'syntactic-kernel',
    term: 'Syntactic Kernel',
    explanationTh:
      'แกนกลางกฎไวยากรณ์หรือโครงสร้างตรรกะที่ใช้วิเคราะห์ความสัมพันธ์ของข้อความและโค้ดอย่างเป็นระบบ',
    pattern: /\bsyntactic\s+kernels?\b/i,
    priority: 10,
  },
  {
    id: 'indirect-prompt-injection',
    term: 'Indirect Prompt Injection',
    explanationTh:
      'การแอบฝังคำสั่งหลอกไว้ในเว็บหรือเอกสารภายนอก เพื่อชักจูงให้ AI Agent ทำตามคำสั่งอันตรายเมื่อเข้าไปอ่านข้อมูลนั้น',
    pattern: /\bindirect\s+prompt\s+injection\b/i,
    priority: 10,
  },
  {
    id: 'forward-pass',
    term: 'Forward Pass',
    explanationTh:
      'การส่งข้อมูลวิ่งผ่านโครงข่ายประสาทเทียม 1 รอบจากจุดรับข้อมูลไปจนคำนวณได้คำตอบออกมา',
    pattern: /\bforward\s+pass(?:es)?\b/i,
    priority: 9,
  },
  {
    id: 'kv-cache',
    term: 'KV Cache',
    explanationTh:
      'ความจำชั่วคราวบนการ์ดจอที่เก็บผลคำนวณของข้อความที่โมเดลอ่านไปแล้ว เพื่อให้ตอบคำถัดไปได้เร็วขึ้นโดยไม่ต้องอ่านซ้ำตั้งแต่ต้น',
    pattern: /\bkv[\s-]?cache\b/i,
    priority: 8,
  },
  {
    id: 'sparse-attention',
    term: 'Sparse Attention',
    explanationTh:
      'เทคนิคให้โมเดลเลือกโฟกัสเฉพาะส่วนสำคัญของข้อความยาวๆ แทนที่จะเปรียบเทียบทุกคำเข้าด้วยกัน ช่วยประหยัดความจำและเวลาคำนวณ',
    pattern: /\b(?:block[\s-]?)?sparse\s+attention\b/i,
    priority: 9,
  },
  {
    id: 'test-time-compute',
    term: 'Test-Time Compute / Learning',
    explanationTh:
      'การให้โมเดลใช้เวลาคิด วิเคราะห์ หรือปรับตัวเพิ่มเติมระหว่างตอนตอบคำถามจริง แทนการพึ่งพาความรู้ตอนฝึกสอนอย่างเดียว',
    pattern: /\btest[\s-]?time\s+(?:compute|scaling|learning|training)\b/i,
    priority: 9,
  },
  {
    id: 'moe',
    term: 'MoE (Mixture-of-Experts)',
    explanationTh:
      'สถาปัตยกรรมที่แบ่งโมเดลใหญ่เป็นกลุ่มผู้เชี่ยวชาญย่อยหลายส่วน แล้วเลือกเปิดใช้เฉพาะส่วนที่ตรงกับคำถามเพื่อประหยัดพลังงานและเร็วขึ้น',
    pattern: /\b(?:mixture[\s-]of[\s-]experts|moe)\b/i,
    priority: 8,
  },
  {
    id: 'quantization',
    term: 'Quantization (FP4 / FP8 / INT4)',
    explanationTh:
      'การบีบอัดตัวเลขภายในโมเดลให้ใช้พื้นที่หน่วยความจำน้อยลง เพื่อให้รันบนการ์ดจอขนาดเล็กลงและตอบเร็วขึ้นโดยพยายามคงความฉลาดไว้',
    pattern: /\b(?:quantization|native\s+fp4|fp4|fp8|int4|int8)\b/i,
    priority: 8,
  },
  {
    id: 'rlhf-rl',
    term: 'Reinforcement Learning (RL / RLHF)',
    explanationTh:
      'การฝึกสอน AI แบบลองผิดลองถูกโดยให้คะแนนรางวัลเมื่อทำถูกต้อง เพื่อให้โมเดลเก่งขึ้นในงานแก้โจทย์หรือเขียนโค้ดจริง',
    pattern: /\b(?:reinforcement\s+learning|rlhf|rlvr|grpo)\b/i,
    priority: 7,
  },
  {
    id: 'prompt-injection',
    term: 'Prompt Injection',
    explanationTh:
      'การโจมตีด้วยการป้อนข้อความหลอกเพื่อสั่งให้ AI ละเมิดกฎเดิมหรือเปิดเผยข้อมูลลับ',
    pattern: /(?<!indirect\s)\bprompt\s+injection\b/i,
    priority: 8,
  },
  {
    id: 'ablation',
    term: 'Ablation Study',
    explanationTh:
      'การทดลองตัดองค์ประกอบบางส่วนของระบบออกทีละชิ้น เพื่อพิสูจน์ว่าส่วนใดช่วยให้ผลลัพธ์ดีขึ้นจริง',
    pattern: /\bablation(?:\s+stud(?:y|ies))?\b/i,
    priority: 8,
  },
  {
    id: 'distillation',
    term: 'Distillation / Distilled (การกลั่นความรู้)',
    explanationTh:
      'การถ่ายทอดความสามารถจากโมเดลขนาดใหญ่ไปฝึกสอนโมเดลขนาดเล็กให้ทำงานได้ใกล้เคียงกันแต่กินสเปกน้อยลงและเร็วขึ้น',
    pattern: /\b(?:knowledge\s+)?distill(?:ation|ed)\b/i,
    priority: 9,
  },
  {
    id: 'perplexity',
    term: 'Perplexity',
    explanationTh:
      'คะแนนวัดความ "ลังเล" ของโมเดลเวลาทายคำถัดไป ยิ่งค่าต่ำแปลว่าโมเดลทำนายภาษาได้แม่นยำขึ้น แต่ไม่ได้การันตีว่าจะไม่ทำพลาดในงานจริง',
    pattern: /\bperplexity\b/i,
    priority: 9,
  },
  {
    id: 'throughput',
    term: 'Throughput',
    explanationTh:
      'ปริมาณงานหรือจำนวนคำ (Tokens) ที่โมเดลสามารถประมวลผลผลิตออกมาได้ต่อวินาที ยิ่งสูงยิ่งรองรับผู้ใช้พร้อมกันได้มากขึ้น',
    pattern: /\bthroughput\b/i,
    priority: 8,
  },
  {
    id: 'latency',
    term: 'Latency (เวลาแฝง)',
    explanationTh:
      'ระยะเวลาที่ผู้ใช้ต้องรอตั้งแต่ส่งคำถามจนโมเดลประมวลผลเสร็จหรือเริ่มตอบ ยิ่งค่าน้อยยิ่งตอบสนองไว',
    pattern: /\blatency\b/i,
    priority: 8,
  },
  {
    id: 'non-inferiority',
    term: 'Non-Inferiority',
    explanationTh:
      'การทดสอบทางสถิติเพื่อพิสูจน์ว่าโมเดลใหม่หรือโมเดลที่เล็กกว่าทำงานได้ไม่แย่ไปกว่าโมเดลตั้งต้นเกินขอบเขตที่ยอมรับได้',
    pattern: /\bnon[- ]?inferiority\b/i,
    priority: 10,
  },
  {
    id: 'provenance',
    term: 'Provenance (การตรวจสอบแหล่งที่มา)',
    explanationTh:
      'บันทึกหลักฐานที่มาของข้อมูล โมเดล หรือโค้ดแต่ละขั้นตอน เพื่อตรวจสอบย้อนกลับได้จริงและป้องกันการปลอมแปลง',
    pattern: /\bprovenance\b/i,
    priority: 9,
  },
  {
    id: 'beam-search',
    term: 'Beam Search',
    explanationTh:
      'เทคนิคการค้นหาคำตอบที่เก็บตัวเลือกที่เป็นไปได้หลายเส้นทางพร้อมกัน แล้วเลือกเส้นทางที่มีความน่าจะเป็นรวมดีที่สุด',
    pattern: /\bbeam\s+search\b/i,
    priority: 9,
  },
  {
    id: 'self-play',
    term: 'Self-Play',
    explanationTh:
      'การฝึก AI โดยให้โมเดลแข่งขันหรือฝึกแก้โจทย์กับตัวเองซ้ำๆ เพื่อพัฒนาทักษะการวางแผนโดยไม่ต้องใช้ข้อมูลที่มนุษย์ทำเฉลยไว้ทั้งหมด',
    pattern: /\bself[- ]?play\b/i,
    priority: 9,
  },
  {
    id: 'belief-state',
    term: 'Belief State',
    explanationTh:
      'การประมาณความน่าจะเป็นของข้อมูลที่มองไม่เห็น (เช่น ไพ่ในมือคู่แข่ง) เพื่อช่วยตัดสินใจในสถานการณ์ที่ข้อมูลไม่สมบูรณ์',
    pattern: /\bbelief\s+states?\b/i,
    priority: 9,
  },
  {
    id: 'cryo-em',
    term: 'Cryo-EM',
    explanationTh:
      'กล้องจุลทรรศน์อิเล็กตรอนแบบแช่แข็งที่ใช้ถ่ายภาพโครงสร้างโปรตีนและโมเลกุล 3 มิติระดับอะตอมเพื่องานวิจัยชีววิทยาและการแพทย์',
    pattern: /\bcryo[- ]?em\b/i,
    priority: 9,
  },
  {
    id: 'macro-f1',
    term: 'F1 / Macro F1',
    explanationTh:
      'คะแนนรวมความสมดุลระหว่างความแม่นยำและความครบถ้วนของการทาย (Macro F1 ให้น้ำหนักทุกหมวดเท่ากันแม้หมวดนั้นมีตัวอย่างน้อย)',
    pattern: /\b(?:macro\s+)?(?:unsafe\s+)?f1\b/i,
    priority: 8,
  },
  {
    id: 'zero-few-shot',
    term: 'Zero-Shot / Few-Shot',
    explanationTh:
      'การสั่งให้ AI ทำงานใหม่ทันทีโดยไม่ให้ตัวอย่างเลย (Zero-Shot) หรือให้ดูตัวอย่างเพียงเล็กน้อยก่อนเริ่มทำจริง (Few-Shot)',
    pattern: /\b(?:zero|few)[- ]?shot\b/i,
    priority: 7,
  },
  {
    id: 'fine-tuning-lora',
    term: 'Fine-Tuning / LoRA',
    explanationTh:
      'การนำโมเดลที่ฝึกไว้แล้วมาสอนเพิ่มเติมด้วยข้อมูลเฉพาะทาง (LoRA ช่วยปรับเพียงชิ้นส่วนขนาดเล็กเพื่อประหยัดต้นทุนการ์ดจอ)',
    pattern: /\b(?:fine[- ]?tun(?:e|ed|ing)|lora|qlora)\b/i,
    priority: 7,
  },
  {
    id: 'rag',
    term: 'RAG',
    explanationTh:
      'เทคนิคให้ AI ค้นหาข้อมูลล่าสุดจากฐานเอกสารจริงก่อนนำมาประกอบการตอบคำถาม เพื่อลดอาการแต่งข้อมูลเอง',
    pattern: /\brag\b|\bretrieval[- ]augmented\s+generation\b/i,
    priority: 7,
  },
  {
    id: 'chain-of-thought',
    term: 'Chain-of-Thought (CoT)',
    explanationTh:
      'การให้โมเดลเขียนขั้นตอนการคิดวิเคราะห์ทีละขั้นก่อนสรุปคำตอบสุดท้าย ช่วยเพิ่มความแม่นยำในโจทย์ตรรกะและคณิตศาสตร์',
    pattern: /\bchain[- ]of[- ]thought\b/i,
    priority: 7,
  },
  {
    id: 'guardrail',
    term: 'Guardrail (รั้วกำกับความปลอดภัย)',
    explanationTh:
      'กฎหรือระบบคัดกรองที่คอยบล็อกคำสั่งอันตราย ข้อมูลรั่วไหล หรือพฤติกรรมที่ไม่พึงประสงค์ของ AI ก่อนส่งผลลัพธ์ออกสู่ผู้ใช้',
    pattern: /\bguardrails?\b/i,
    priority: 7,
  },
  {
    id: 'embedding',
    term: 'Embedding',
    explanationTh:
      'การแปลงข้อความหรือภาพเป็นชุดตัวเลขที่แทนความหมาย เพื่อให้คอมพิวเตอร์ค้นหาความคล้ายคลึงกันได้รวดเร็ว',
    pattern: /\bembeddings?\b/i,
    priority: 7,
  },
  {
    id: 'multimodal',
    term: 'Multimodal',
    explanationTh:
      'ความสามารถของโมเดลที่เข้าใจและประมวลผลข้อมูลได้หลายรูปแบบพร้อมกัน เช่น ข้อความ รูปภาพ เสียง และวิดีโอ',
    pattern: /\bmultimodal\b/i,
    priority: 6,
  },
  {
    id: 'synthetic-data',
    term: 'Synthetic Data (ข้อมูลสังเคราะห์)',
    explanationTh:
      'ข้อมูลที่ใช้ AI หรือโปรแกรมจำลองสร้างขึ้นมาแทนข้อมูลจริง เพื่อใช้ฝึกสอนหรือทดสอบระบบเมื่อข้อมูลจริงหายากหรือติดข้อจำกัดความเป็นส่วนตัว',
    pattern: /\bsynthetic\s+data\b/i,
    priority: 7,
  },
  {
    id: 'reward-model',
    term: 'Reward Model',
    explanationTh:
      'โมเดลผู้ตัดสินที่ใช้ให้คะแนนว่าคำตอบใดของ AI ดีและตรงความต้องการมากกว่า เพื่อนำไปป้อนให้ระบบเรียนรู้ปรับปรุงตัวเอง',
    pattern: /\breward\s+models?\b/i,
    priority: 8,
  },
  {
    id: 'calibration',
    term: 'Calibration (การเทียบความมั่นใจ)',
    explanationTh:
      'ความสอดคล้องระหว่างระดับความมั่นใจที่โมเดลรายงานกับโอกาสที่คำตอบจะถูกต้องจริง (เช่น มั่นใจ 80% ก็ควรตอบถูกจริงราว 80%)',
    pattern: /\bcalibrat(?:ed|ion)\b/i,
    priority: 8,
  },
  {
    id: 'out-of-distribution',
    term: 'Out-of-Distribution (OOD)',
    explanationTh:
      'ข้อมูลหรือสถานการณ์ใหม่ที่ต่างไปจากชุดข้อมูลตอนฝึกสอน มักเป็นจุดที่โมเดล AI เกิดข้อผิดพลาดได้ง่าย',
    pattern: /\bout[- ]of[- ]distribution\b|\bood\b/i,
    priority: 8,
  },
  {
    id: 'post-hoc-verifier',
    term: 'Post-Hoc Verification',
    explanationTh:
      'การตรวจสอบความถูกต้องของคำตอบอีกครั้งหลังจากโมเดลสร้างคำตอบเสร็จแล้ว เพื่อจับข้อผิดพลาดก่อนส่งให้ผู้ใช้',
    pattern: /\bpost[- ]?hoc\b|\bverifiers?\b/i,
    priority: 8,
  },
  {
    id: 'mcp',
    term: 'MCP (Model Context Protocol)',
    explanationTh:
      'มาตรฐานกลางสำหรับเชื่อมต่อ AI Agent เข้ากับฐานข้อมูล เครื่องมือ และบริการภายนอกโดยไม่ต้องเขียนตัวเชื่อมแยกทีละระบบ',
    pattern: /\bmcp\b|\bmodel\s+context\s+protocol\b/i,
    priority: 8,
  },
  {
    id: 'pareto',
    term: 'Pareto Frontier',
    explanationTh:
      'เส้นขอบของทางเลือกที่ดีที่สุดในการแลกเปลี่ยนระหว่างสองเป้าหมาย เช่น ความเร็วกับความแม่นยำ ซึ่งไม่มีจุดใดดีขึ้นได้อีกโดยไม่เสียอีกด้าน',
    pattern: /\bpareto\b/i,
    priority: 9,
  },
  {
    id: 'inference',
    term: 'Inference',
    explanationTh:
      'ขั้นตอนการนำโมเดล AI ที่ฝึกสอนเสร็จแล้วมารันใช้งานจริงเพื่อตอบคำถามหรือวิเคราะห์ข้อมูล',
    pattern: /\binference\b/i,
    priority: 5,
  },
  {
    id: 'prefill-decode',
    term: 'Prefill / Decoding',
    explanationTh:
      '2 ขั้นตอนหลักเวลา AI ตอบคำถาม: Prefill คือช่วงอ่านคำสั่งทั้งหมดครั้งแรก ส่วน Decoding คือช่วงทยอยพิมพ์คำตอบทีละคำ',
    pattern: /\b(?:prefill|ttft|time[\s-]to[\s-]first[\s-]token)\b/i,
    priority: 7,
  },
  {
    id: 'triton-kernel',
    term: 'Triton / GPU Kernel',
    explanationTh:
      'ชุดคำสั่งระดับล่างที่เขียนขึ้นเพื่อสั่งงานชิปการ์ดจอโดยตรงให้คำนวณได้เร็วและกินไฟน้อยกว่าโค้ดทั่วไป',
    pattern: /\btriton\s+kernels?\b/i,
    priority: 8,
  },
  {
    id: 'hallucination',
    term: 'Hallucination',
    explanationTh:
      'อาการที่โมเดล AI แต่งข้อมูลหรืออ้างอิงที่ไม่มีอยู่จริงขึ้นมาตอบอย่างมั่นใจ',
    pattern: /\bhallucinations?\b/i,
    priority: 6,
  },
  {
    id: 'vram',
    term: 'VRAM',
    explanationTh:
      'หน่วยความจำบนตัวการ์ดจอ (GPU) ซึ่งมักเป็นคอขวดสำคัญที่สุดในการรันโมเดล AI ขนาดใหญ่หรืออ่านเอกสารยาวๆ',
    pattern: /\bvram\b/i,
    priority: 6,
  },
  {
    id: 'context-window',
    term: 'Context Window',
    explanationTh:
      'ปริมาณข้อความสูงสุดที่โมเดลสามารถอ่านและจดจำพร้อมกันได้ในหนึ่งรอบคำถาม',
    pattern: /\bcontext\s+window\b/i,
    priority: 5,
  },
];

/**
 * Matches curated plain-Thai glossary explanations for technical jargon
 * actually present in a research article, sorted by niche priority.
 */
export function extractResearchGlossaryTerms(
  item: NewsItem,
  maxTerms = 6
): GlossaryEntry[] {
  const haystack = [
    item.title_th ?? '',
    item.tldr_th ?? '',
    ...(item.key_facts ?? []).flatMap((kf) => [kf.label, kf.value]),
    ...(item.summary_bullets ?? []),
  ].join(' ');

  if (!haystack.trim()) return [];

  const matched = RESEARCH_GLOSSARY.filter((entry) =>
    entry.pattern.test(haystack)
  ).sort((a, b) => b.priority - a.priority);

  return matched.slice(0, maxTerms);
}
