/**
 * GreenOps Real Multimodal Vision Audit Service
 * Analyzes uploaded cloud architecture diagrams, CI/CD logs/screenshots, or energy bills
 * using BOTH Google Gemini 2.5 Flash (`inlineData`) and Cloudflare Workers AI Vision
 * (`@cf/meta/llama-3.2-11b-vision-instruct`).
 */

import { GoogleGenAI } from '@google/genai';
import { WorkersAiBinding } from './cloudflareAiService';

export const WORKERS_AI_VISION_MODEL = '@cf/meta/llama-3.2-11b-vision-instruct';

export interface VisionAuditInput {
  imageBase64: string;
  mimeType?: string;
  prompt?: string;
}

export interface VisionAuditResult {
  executedLive: boolean;
  provider: 'google-gemini-multimodal' | 'cloudflare-workers-ai-vision' | 'hybrid-dual-vision' | 'unconfigured';
  geminiAnalysis?: string;
  cloudflareAnalysis?: string;
  findings: string[];
  timestamp: string;
}

function base64ToUint8Array(base64: string): number[] {
  const clean = base64.replace(/^data:[^;]+;base64,/, '');
  const binary = atob(clean);
  const bytes: number[] = new Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function runMultimodalVisionAudit(
  input: VisionAuditInput,
  options?: { geminiApiKey?: string; aiBinding?: WorkersAiBinding }
): Promise<VisionAuditResult> {
  const cleanBase64 = input.imageBase64.replace(/^data:[^;]+;base64,/, '').trim();
  const mimeType = input.mimeType || 'image/png';
  const prompt =
    input.prompt ||
    'Audit this cloud/CI-CD image or architecture diagram for carbon intensity risks, inefficient compute regions, and actionable GreenOps optimizations.';

  const apiKey =
    options?.geminiApiKey ||
    (typeof process !== 'undefined' ? process.env.GEMINI_API_KEY : undefined);

  let geminiAnalysis: string | undefined;
  let cloudflareAnalysis: string | undefined;

  const tasks: Promise<void>[] = [];

  if (apiKey && apiKey !== 'MY_GEMINI_API_KEY') {
    tasks.push(
      (async () => {
        try {
          const ai = new GoogleGenAI({ apiKey });
          const response = await ai.models.generateContent({
            model: (typeof process !== 'undefined' && process.env.GEMINI_MODEL) || 'gemini-2.5-flash',
            contents: [
              {
                role: 'user',
                parts: [
                  { inlineData: { data: cleanBase64, mimeType } },
                  { text: prompt }
                ]
              }
            ]
          });
          if (response.text) {
            geminiAnalysis = response.text.trim();
          }
        } catch (err) {
          console.warn('Gemini multimodal vision error:', err instanceof Error ? err.message : String(err));
        }
      })()
    );
  }

  if (options?.aiBinding) {
    tasks.push(
      (async () => {
        try {
          const imageBytes = base64ToUint8Array(cleanBase64);
          const raw = (await options.aiBinding!.run(WORKERS_AI_VISION_MODEL, {
            image: imageBytes,
            prompt,
            max_tokens: 400
          })) as { description?: string; response?: string };
          const text = raw?.description || raw?.response;
          if (text) {
            cloudflareAnalysis = text.trim();
          }
        } catch (err) {
          console.warn('Cloudflare Workers AI vision error:', err instanceof Error ? err.message : String(err));
        }
      })()
    );
  }

  await Promise.all(tasks);

  let provider: VisionAuditResult['provider'] = 'unconfigured';
  if (geminiAnalysis && cloudflareAnalysis) provider = 'hybrid-dual-vision';
  else if (geminiAnalysis) provider = 'google-gemini-multimodal';
  else if (cloudflareAnalysis) provider = 'cloudflare-workers-ai-vision';

  const findings: string[] = [];
  if (geminiAnalysis) findings.push(`Gemini 2.5 Flash Vision: ${geminiAnalysis.slice(0, 220)}`);
  if (cloudflareAnalysis) findings.push(`Cloudflare Workers AI Vision: ${cloudflareAnalysis.slice(0, 220)}`);
  if (findings.length === 0) {
    findings.push('No live vision provider available (configure GEMINI_API_KEY or Cloudflare Workers AI binding).');
  }

  return {
    executedLive: Boolean(geminiAnalysis || cloudflareAnalysis),
    provider,
    geminiAnalysis,
    cloudflareAnalysis,
    findings,
    timestamp: new Date().toISOString()
  };
}
