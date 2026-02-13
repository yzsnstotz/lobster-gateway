/**
 * Lint stub - placeholder for future video compilation-time validation rules
 */
export function lintVideoConfig(config: {
  prompt: string;
  frames: number;
  seed: number;
  imageUrls: string[];
}): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  
  // Basic validation
  if (!config.prompt || config.prompt.trim().length === 0) {
    errors.push('Prompt is required');
  }
  
  if (config.frames !== 121 && config.frames !== 241) {
    errors.push('Frames must be 121 or 241');
  }
  
  if (config.imageUrls.length === 0) {
    errors.push('At least one image URL is required');
  }
  
  return {
    valid: errors.length === 0,
    errors,
  };
}
