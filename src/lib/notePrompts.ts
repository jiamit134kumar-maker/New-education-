/**
 * Shared Flat Section-Tag AI Notes Prompt Builder (Zero Nested JSON, KaTeX Math,
 * 360-degree 3D Math Solids, and Step-Synced Animated Labeled Hindi 2D SVGs).
 * Used by both server.ts (/api/ai/stage2-notes & /api/generate-notes) and regeneration flows.
 */

export function buildNotesLanguageMatrixPrompt(subjectName: string): string {
  const s = subjectName.toLowerCase();
  const isHindiOrSanskrit =
    /\b(hindi|sanskrit)\b/.test(s) || /हिंदी|हिन्दी|संस्कृत/.test(subjectName);
  const isEnglish = /\b(english|eng)\b/.test(s) || /अंग्रेजी|अंग्रेज़ी/.test(subjectName);

  if (isHindiOrSanskrit) {
    return [
      'LANGUAGE MATRIX RULE (STRICT — HINDI / SANSKRIT):',
      '- Write 100% in pure, natural Hindi (Devanagari) or Sanskrit as appropriate.',
      '- ZERO English words anywhere in headings, definitions, examples, or VVI points.',
    ].join('\n');
  }

  if (isEnglish) {
    return [
      'LANGUAGE MATRIX RULE (ENGLISH SUBJECT):',
      '- Write headings, grammar structure lines (e.g., Subject + V2 + Object), and examples clearly in English with concise Hindi recognition rules (पहचान नियम) so Bihar Board students master it easily.',
    ].join('\n');
  }

  return [
    'LANGUAGE MATRIX RULE (BIHAR BOARD MATHS / SCIENCE / SOCIAL SCIENCE):',
    '- Write ALL explanations, definitions, steps, and VVI notes in natural, student-friendly Hindi (Devanagari).',
    '- Keep ONLY key scientific/technical terms or topic names in English inside parentheses, e.g., "प्रकाश संश्लेषण (Photosynthesis)", "परिमेय संख्या (Rational Number)".',
  ].join('\n');
}

export function buildFlatTagNotesPrompt(params: {
  className: string;
  subjectName: string;
  topicName: string;
  extractedText?: string;
  researchBrief?: string;
  existingNoteText?: string;
  urls?: string[];
  texts?: string[];
  isRegen?: boolean;
}): string {
  const langRules = buildNotesLanguageMatrixPrompt(params.subjectName);

  const lines = [
    'You are a senior Bihar Board / NCERT Topper Coaching Teacher writing a crisp, textbook-grade, open color-coded copy note.',
    `Class: ${params.className}`,
    `Subject: ${params.subjectName}`,
    `Topic: ${params.topicName}`,
    params.researchBrief ? `\nDeep Concept Research Dossier:\n${params.researchBrief}` : '',
    params.extractedText ? `\nExtracted Source Content:\n${params.extractedText}` : '',
    params.texts && params.texts.length > 0
      ? `\nTeacher Written Notes:\n${params.texts.join('\n---\n')}`
      : '',
    params.urls && params.urls.length > 0
      ? `\nReference URLs:\n${params.urls.join('\n')}`
      : '',
    params.existingNoteText
      ? `\nExisting Note to Improve & Enrich:\n${params.existingNoteText}`
      : '',
    params.isRegen
      ? '\nTask: Dramatically enrich and rewrite this note into the clean Flat Section-Tag format with true KaTeX math, rich examples, comparison table/experiment if relevant, an interactive 3D or animated SVG visual diagram, and 2-Minute Quick Revision.'
      : '\nTask: Generate a COMPLETE, rich 6-to-10-section NCERT / Bihar Board chapter note in the Flat Section-Tag format below.',
    '',
    langRules,
    '',
    'CRITICAL OUTPUT FORMAT — FLAT SECTION TAGS ONLY (NEVER OUTPUT JSON! NEVER USE { "topic_name": ... }! NEVER REPEAT PHRASES!):',
    'Write deeply researched, exam-ready Bihar Board / NCERT coaching notes using these exact flat tags in logical order (generate AT LEAST 6 to 10 substantive sections):',
    '',
    '[[TITLE]] Exact Chapter / Topic Title',
    '[[HEADING]] 1. परिचय (Introduction)',
    '[[POINTS]]',
    '• **मुख्य बिंदु:** संक्षिप्त, सरल और सटीक हिंदी व्याख्या।',
    '➜ **उप-बिंदु / कारण:** मुख्य बिंदु का कारण या पहचान नियम।',
    '• **महत्वपूर्ण तथ्य:** दैनिक जीवन या परीक्षा के सरल उदाहरण के साथ।',
    '[[DEF]] परिभाषा का नाम :: स्पष्ट मानक NCERT परिभाषा।',
    '[[HEADING]] 2. मुख्य प्रकार, नियम एवं सिद्धांत',
    '[[POINTS]]',
    '• **प्रकार 1:** स्पष्ट व्याख्या।',
    '➜ **पहचान / उदाहरण:** सरल उदाहरण।',
    '• **प्रकार 2:** स्पष्ट व्याख्या।',
    '[[FORMULA]] सूत्र का नाम :: $\\frac{a}{b}$ या $a^m \\times a^n = a^{m+n}$ :: संक्षिप्त अर्थ व मात्रक',
    '[[TABLE]] (include when comparing 2 concepts, e.g. परिमेय vs अपरिमेय, ऊष्माक्षेपी vs ऊष्माशोषी, Active vs Passive)',
    'स्तंभ 1 | स्तंभ 2',
    'मान 1 | मान 2',
    '[[EXPERIMENT]] (include ONLY for Chemistry/Science lab topics) प्रयोग का नाम :: सामग्री :: विधि :: अवलोकन :: निष्कर्ष',
    '[[EXAMPLE]] प्रश्न ($LaTeX$ सहित) :: दिया है: ... -> सूत्र: ... -> हल: ... -> उत्तर: अंतिम उत्तर',
    '[[VVI]] बिहार बोर्ड परीक्षा में बार-बार पूछा जाने वाला महत्वपूर्ण तथ्य (1-mark / 2-mark / 5-mark)।',
    '[[REVISION]]',
    '✓ 2-मिनट त्वरित पुनरावृत्ति बिंदु 1।',
    '✓ 2-मिनट त्वरित पुनरावृत्ति बिंदु 2।',
    '',
    'KATEX TEXTBOOK MATH, SYMBOLIC COPY FLOW & CHEMISTRY RULE (MANDATORY):',
    '- Wrap EVERY fraction, exponent, square root, equation, and chemical formula cleanly inside single-line $...$ or $$...$$ LaTeX delimiters (NEVER break $...$ or $$...$$ across multiple lines, NEVER leave unclosed $)!',
    '- SIMULTANEOUS EQUATIONS RULE: ALWAYS write simultaneous equations cleanly on ONE single KaTeX line (e.g. `$$a_1x + b_1y = c_1 \\quad \\text{तथा} \\quad a_2x + b_2y = c_2$$`). NEVER split `\\begin{cases}` across multiple lines!',
    '- Examples: $\\frac{2}{5}$, $-\\frac{3}{7}$, $3^{-2}$, $\\sqrt{x}$, $3\\text{Fe} + 4\\text{H}_2\\text{O} \\rightarrow \\text{Fe}_3\\text{O}_4 + 4\\text{H}_2$, $\\text{CO}_2$, $\\text{H}_2\\text{SO}_4$.',
    '- NEVER write ugly code math like 3^(-2) or (2/5) outside $...$!',
    '- Use authentic clean copy-style flow: • for main points, ➜ for nested sub-explanations/steps, and clear दिया है / सूत्र / हल / उत्तर inside [[EXAMPLE]].',
    '- NEGATIVE NUMBER LINE RULE: Whenever teaching negative rational numbers (e.g., $-\\frac{3}{7}$), place $0$ clearly toward center-right, positive ticks ($1, 2$) to the right of $0$, and negative ticks ($-1, -2$) clearly to the LEFT of $0$ with accurate minus signs and exact equal sub-divisions between $0$ and $-1$.',
    '',
    'INTERACTIVE 3D SOLID RULE (INCLUDE ONLY FOR 3D MENSURATION SOLIDS):',
    '- If the topic involves a 3D Math solid (घन/Cube, घनाभ/Cuboid, बेलन/Cylinder, शंकु/Cone, गोला/Sphere, प्रिज़्म/Prism, पिरामिड/Pyramid), include:',
    '[[3D:cube]] (exact key: cube | cuboid | cylinder | cone | sphere | prism | pyramid) चित्र का शीर्षक :: चरण 1 की 2-लाइन सरल हिंदी व्याख्या || चरण 2 || चरण 3 || चरण 4',
    '- For all 2D diagrams (Number Line, Graphs, Flowcharts, Cycles, Trees, Timelines, Comparisons), DO NOT waste tokens writing raw `<svg>` XML here — our dedicated Interactive Diagram Blueprint engine automatically crafts crystal-clear 60fps diagrams in the next step!',
    '',
    'ANTI-REPETITION & COMPLETENESS RULE:',
    '- Include at least 2-3 [[EXAMPLE]] blocks (for Maths/Science/English) and 1-2 [[VVI]] blocks.',
    '- Stop cleanly right after [[REVISION]]. Never repeat words, phrases, or filler.',
  ];

  return lines.filter((l) => l !== undefined).join('\n');
}

/**
 * Dedicated Lightweight Diagram Blueprint Prompt (~800-1200 tokens):
 * Produces 1-2 structured JSON `diagram_blueprint` specifications using our
 * 7 Universal Subject Archetypes so EVERY topic across Maths, Science, SST,
 * History, Geography, Hindi & English gets a crisp, zero-overlap 60fps diagram!
 */
export function buildDedicatedDiagramBlueprintPrompt(params: {
  className: string;
  subjectName: string;
  topicName: string;
  researchBrief?: string;
  extractedText?: string;
}): string {
  const langRules = buildNotesLanguageMatrixPrompt(params.subjectName);

  return [
    'You are an expert Bihar Board / NCERT Interactive Visual Teacher designing 1 (or at most 2) ultra-clear, step-by-step animated diagram blueprints in strict JSON.',
    `Class: ${params.className}`,
    `Subject: ${params.subjectName}`,
    `Topic: ${params.topicName}`,
    params.researchBrief ? `\nTopic Research:\n${params.researchBrief.slice(0, 3200)}` : '',
    params.extractedText ? `\nKey Source Excerpt:\n${params.extractedText.slice(0, 1800)}` : '',
    '',
    langRules,
    '',
    'CHOOSE THE BEST 1 OR 2 ARCHETYPES FROM THESE 7 UNIVERSAL ARCHETYPES:',
    '1) "number_line" — Rational numbers, integers, inequalities on a number line:',
    '   { "archetype": "number_line", "title": "...", "min": -2, "max": 2, "denominator": 4, "targetValue": -0.75, "targetLabel": "-3/4", "jumpDirection": "left", "jumpCount": 3, "steps": ["...", "...", "...", "..."] }',
    '2) "geometry_or_graph" — MANDATORY for ALL Maths geometry (Triangles, Heron\'s Formula, Pythagoras, Circles, Angles, Linear Graphs, Optics Rays — NEVER use plain flowchart boxes for geometry!):',
    '   { "archetype": "geometry_or_graph", "title": "...", "axes": { "show": false, "xMin": -1, "xMax": 9, "yMin": -1.5, "yMax": 6 }, "segments": [{ "x1": 1, "y1": 1, "x2": 7, "y2": 1, "label": "भुजा c", "color": "#38BDF8", "stepIndex": 0 }], "points": [{ "x": 1, "y": 1, "label": "A", "color": "#38BDF8", "stepIndex": 0 }], "polygonFill": { "points": [{ "x": 1, "y": 1 }, { "x": 7, "y": 1 }, { "x": 3.5, "y": 5 }], "color": "#22D3EE", "stepIndex": 2 }, "formulaOverlays": [{ "text": "s = (a + b + c) / 2", "x": 4, "y": -0.3, "color": "#FBBF24", "stepIndex": 2 }], "circles": [], "labels": [{ "x": 4, "y": 2.5, "text": "△ ABC क्षेत्रफल", "color": "#34D399", "stepIndex": 2 }], "steps": ["...", "...", "...", "..."] }',
    '3) "flowchart" — Sequential non-geometric processes (digestion, electric motor working, chemical reactions, grammar flow):',
    '   { "archetype": "flowchart", "title": "...", "nodes": [{ "id": "n1", "label": "मुख (Mouth)", "sublabel": "लार व एमाइलेज़", "color": "#38BDF8", "iconifyIcon": "twemoji:water-wave", "stepIndex": 0 }], "edges": [{ "from": "n1", "to": "n2", "label": "भोजन नली", "stepIndex": 1 }], "steps": ["...", "...", "...", "..."] }',
    '4) "process_cycle" — Cyclic processes (Photosynthesis, Water Cycle, Nitrogen Cycle, Carbon Cycle, Rock Cycle):',
    '   { "archetype": "process_cycle", "title": "...", "nodes": [{ "id": "c1", "label": "सूर्य का प्रकाश", "sublabel": "ऊर्जा स्रोत", "color": "#FBBF24", "iconifyIcon": "twemoji:sun", "stepIndex": 0 }], "edges": [{ "from": "c1", "to": "c2", "label": "अवशोषण", "stepIndex": 1 }], "steps": ["...", "...", "...", "..."] }',
    '5) "hierarchy_tree" — Classifications & taxonomies (Samas Types, Matter Classification, Real Numbers, Plant Kingdom, Government Organs):',
    '   { "archetype": "hierarchy_tree", "title": "...", "nodes": [{ "id": "root", "label": "समास के भेद", "color": "#38BDF8", "stepIndex": 0 }, { "id": "c1", "parentId": "root", "label": "अव्ययीभाव", "sublabel": "पहला पद प्रधान", "color": "#34D399", "stepIndex": 1 }], "steps": ["...", "...", "...", "..."] }',
    '6) "timeline" — History / SST chronological events (1857 Revolt, Freedom Movement, Evolution):',
    '   { "archetype": "timeline", "title": "...", "nodes": [{ "id": "t1", "year": "1857", "label": "मेरठ विद्रोह", "sublabel": "10 मई से शुरुआत", "color": "#F59E0B", "stepIndex": 0 }], "steps": ["...", "...", "...", "..."] }',
    '7) "comparison_split" — Side-by-side 2-column comparison (Physical vs Chemical Change, Plant vs Animal Cell, Metallic vs Non-Metallic):',
    '   { "archetype": "comparison_split", "title": "...", "leftTitle": "भौतिक परिवर्तन", "rightTitle": "रासायनिक परिवर्तन", "nodes": [{ "id": "l1", "column": "left", "label": "नया पदार्थ नहीं बनता", "sublabel": "उदा: बर्फ का पिघलना", "color": "#38BDF8", "stepIndex": 0 }, { "id": "r1", "column": "right", "label": "नया पदार्थ बनता है", "sublabel": "उदा: लोहे में जंग", "color": "#F59E0B", "stepIndex": 0 }], "steps": ["...", "...", "...", "..."] }',
    '',
    'CRITICAL DOCUMENTARY RULES:',
    '- Return STRICT JSON ONLY: { "diagrams": [ { ...blueprint1 } ] } (1 diagram normally, max 2 if topic clearly benefits from a second visual).',
    '- NEVER return raw SVG strings or markdown code fences.',
    '- Keep node labels crisp (2-5 words) and sublabels short (3-6 words). For Science/Biology/SST nodes, include a clean `iconifyIcon` (e.g. "twemoji:sun", "twemoji:leaf-fluttering-in-wind", "twemoji:droplet", "mdi:atom", "twemoji:microscope", "twemoji:globe-showing-asia-australia").',
    '- Every diagram MUST have 4 to 6 warm, documentary-style Hindi `steps[]` (each 18 to 40 words). NEVER prefix any step with "चरण 1:", "चरण 2:", "Step 1:", or "Step 2:"! Highlight 1-2 key terms per step with `**bold**`.',
    '- Every node/edge/point/segment MUST have a valid 0-based `stepIndex` from `0` to `steps.length - 1` so the diagram draws progressively step-by-step in sync with the teacher voice!',
    '- Use vibrant dark-canvas hex colors ONLY: "#38BDF8", "#34D399", "#FBBF24", "#A78BFA", "#FB7185", "#F97316", "#2DD4BF".',
  ].join('\n');
}

