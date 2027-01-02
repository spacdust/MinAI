const CORRUPTED_SPECIAL_TOKEN_PATTERN =
  "<[\\s|｜]*(?:begin[_▁\\-\\s]*of[_▁\\-\\s]*sentence|end[_▁\\-\\s]*of[_▁\\-\\s]*sentence|begin[_▁\\-\\s]*of[_▁\\-\\s]*text|end[_▁\\-\\s]*of[_▁\\-\\s]*text|endoftext|im_start|im_end|eot_id|start_header_id|end_header_id|tool[_▁\\-\\s]*calls?[_▁\\-\\s]*(?:begin|end)|tool[_▁\\-\\s]*sep|finetune_right_pad_id|reserved_special_token_\\d+)[\\s|｜]*>|<[|｜]\\s*(?:User|Assistant)\\s*[|｜]>";

const CORRUPTED_SPECIAL_TOKEN_TEST_RE = new RegExp(CORRUPTED_SPECIAL_TOKEN_PATTERN, "i");
const CORRUPTED_SPECIAL_TOKEN_REPLACE_RE = new RegExp(CORRUPTED_SPECIAL_TOKEN_PATTERN, "gi");

const CORRUPTED_CODE_BLOCK_RE = /```/;
const LEAKED_TOOL_MARKER_TEST_RE = /\[(?:Simulasi\s+)?Tool(?:\s*Call)?\s*:\s*[^\]]+\]/i;
const LEAKED_TOOL_MARKER_REPLACE_RE = /\[(?:Simulasi\s+)?Tool(?:\s*Call)?\s*:\s*[^\]]*\]/gi;
const LEAKED_TOOL_TAG_TEST_RE =
  /<\s*\/?\s*(?:tool(?:[\s_-]+(?:call|use|end|result|output|input))?|function(?:[\s_-]+call)?|invoke)\b/i;
const LEAKED_DSML_TEST_RE = /<\s*\/?\s*(?:[|｜]\s*)*DSML\b/i;
const LEAKED_INTERNAL_TOOL_NAME_RE =
  /\b(?:save_order|escalate_to_human|send_product_image|pause_followup|pause_crm|update_lead_notes)\b/i;

export function hasCorruptedLlmOutput(raw: string): boolean {
  if (!raw) return false;
  if (CORRUPTED_SPECIAL_TOKEN_TEST_RE.test(raw)) return true;
  if (CORRUPTED_CODE_BLOCK_RE.test(raw)) return true;
  if (LEAKED_TOOL_MARKER_TEST_RE.test(raw)) return true;
  if (LEAKED_TOOL_TAG_TEST_RE.test(raw)) return true;
  if (LEAKED_DSML_TEST_RE.test(raw)) return true;
  if (LEAKED_INTERNAL_TOOL_NAME_RE.test(raw)) return true;
  if (/<think\b/i.test(raw) && !/<\/think>/i.test(raw)) return true;
  return false;
}

export function formatForWhatsApp(text: string): string {
  return text
    .replace(/<think\b[\s\S]*?<\/think>/gi, "")
    .replace(/<think\b[\s\S]*$/gi, "")
    .replace(/<\/think>/gi, "")
    .replace(CORRUPTED_SPECIAL_TOKEN_REPLACE_RE, "")
    .replace(LEAKED_TOOL_MARKER_REPLACE_RE, "")
    .replace(/<\s*(?:[|｜]\s*)*DSML\b[\s\S]*?<\s*\/\s*(?:[|｜]\s*)*DSML\b[^>]*>/gi, "")
    .replace(/<\s*(?:[|｜]\s*)*DSML\b[\s\S]*$/gi, "")
    .replace(/<\s*\/?\s*(?:[|｜]\s*)*DSML[^>]*>/gi, "")
    .replace(
      /<\s*(tool(?:[\s_-]+(?:call|use|end|result|output|input))?|function(?:[\s_-]+call)?|invoke)\b[\s\S]*?<\s*\/\s*(?:tool(?:[\s_-]+(?:call|use|end|result|output|input))?|function(?:[\s_-]+call)?|invoke)\s*>/gi,
      ""
    )
    .replace(
      /<\s*(?:tool(?:[\s_-]+(?:call|use|end|result|output|input))?|function(?:[\s_-]+call)?|invoke)\b[\s\S]*$/gi,
      ""
    )
    .replace(
      /<\s*\/\s*(?:tool(?:[\s_-]+(?:call|use|end|result|output|input))?|function(?:[\s_-]+call)?|invoke)\s*>/gi,
      ""
    )
    .replace(/^\s*\[(?:Admin Manusia|Admin|Bot|AI|CS|Pelanggan)\]\s*:\s*/i, "")
    .replace(/^#{1,6}\s+(.+)$/gm, (_m, heading: string) => `*${heading.replace(/^\*+|\*+$/g, "").trim()}*`)
    .replace(/\*\*([^*\n]+)\*\*/g, "*$1*")
    .trim();
}
