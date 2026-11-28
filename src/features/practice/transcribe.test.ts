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

  it('asks for words as spoken (faults kept) and only names the saved expression', () => {
    const p = buildTranscribePrompt({ expressionFr: 'lutter contre le stress' });
    expect(p).toContain('y compris les fautes');
    expect(p).toContain('ne rien corriger');
    expect(p).toContain('Vocabulaire possible : lutter contre le stress.');
    expect(buildTranscribePrompt({})).not.toContain('Vocabulaire');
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
    expect(transcribeCostUsd(60)).toBeCloseTo(0.006);
  });
});
