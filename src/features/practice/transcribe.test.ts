import { describe, expect, it } from 'vitest';
import { audioExtension, base64ByteLength, buildTranscribePrompt, cleanTranscript, transcribeCostUsd } from '../../../supabase/functions/_shared/transcribe';

describe('transcribe helpers', () => {
  it('maps MediaRecorder mime types (Android webm/opus, iOS mp4) to accepted extensions', () => {
    expect(audioExtension('audio/webm;codecs=opus')).toBe('webm');
    expect(audioExtension('audio/mp4')).toBe('mp4');
    expect(audioExtension('audio/ogg; codecs=opus')).toBe('ogg');
    expect(audioExtension('audio/x-wav')).toBe('wav');
    expect(audioExtension('text/plain')).toBeNull();
    expect(audioExtension(undefined)).toBeNull();
  });

  it('asks for words as spoken and names the practiced expression', () => {
    const p = buildTranscribePrompt({ expressionFr: 'lutter contre le stress', pattern: 'lutter contre + GN' });
    expect(p).toContain('sans corriger');
    expect(p).toContain('lutter contre le stress ; lutter contre + GN');
    expect(buildTranscribePrompt({})).not.toContain('Expression travaillée');
  });

  it('treats empty / punctuation-only output as no speech', () => {
    expect(cleanTranscript('  Je  fais du sport. ')).toBe('Je fais du sport.');
    expect(cleanTranscript('...')).toBe('');
    expect(cleanTranscript('…')).toBe('');
    expect(cleanTranscript(null)).toBe('');
  });

  it('computes decoded size and cost', () => {
    expect(base64ByteLength(btoa('abcd'))).toBe(4);
    expect(base64ByteLength(btoa('abcde'))).toBe(5);
    expect(base64ByteLength('')).toBe(0);
    expect(transcribeCostUsd(60)).toBeCloseTo(0.003);
  });
});
