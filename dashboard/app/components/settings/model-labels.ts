export const aspectLabels: Record<string, string> = {
  '': '自动',
  '1:1': '1:1（方图）',
  '3:4': '3:4（竖图）',
  '4:3': '4:3（横图）',
  '16:9': '16:9（宽屏）',
  '9:16': '9:16（竖屏）',
  '2:3': '2:3（竖版）',
  '3:2': '3:2（横版）',
  '21:9': '21:9（超宽）',
  '1:4': '1:4（长竖）',
  '4:1': '4:1（长横）',
  '1:8': '1:8（极竖）',
  '8:1': '8:1（极横）',
}

export const qualityLabels: Record<string, string> = {
  '': '模型默认',
  auto: 'auto（自动）',
  low: 'low（低）',
  medium: 'medium（中）',
  high: 'high（高）',
  xhigh: 'xhigh（超高）',
  max: 'max（极致）',
}

export const qualityBadgeLabels: Record<string, string> = {
  auto: '画质 auto',
  low: '画质 low',
  medium: '画质 medium',
  high: '画质 high',
  xhigh: '画质 xhigh',
  max: '画质 max',
}

export const resolutionLabels: Record<string, string> = {
  '': '模型默认',
  auto: 'auto（自动）',
  '0.5K': '0.5K',
  '1K': '1K',
  '2K': '2K',
  '4K': '4K',
  '8K': '8K',
  '1024x1024': '1024×1024（方图）',
  '1024x1536': '1024×1536（竖图）',
  '1536x1024': '1536×1024（横图）',
  '1536x864': '1536×864（宽屏）',
  '864x1536': '864×1536（竖屏）',
  '2048x2048': '2048×2048（高清方图）',
}

export const formatLabels: Record<string, string> = {
  '': '模型默认',
  png: 'PNG',
  jpeg: 'JPEG',
  webp: 'WebP',
}

export const backgroundLabels: Record<string, string> = {
  '': '模型默认',
  auto: 'auto（自动）',
  opaque: 'opaque（不透明）',
  transparent: 'transparent（透明背景）',
}

export const backgroundBadgeLabels: Record<string, string> = {
  auto: '自动背景',
  opaque: '不透明背景',
  transparent: '透明背景',
}
