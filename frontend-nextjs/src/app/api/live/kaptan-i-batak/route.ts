import { cupLiveHandlers } from '@/lib/mundialServer';

export const runtime = 'nodejs';

export const { GET, POST } = cupLiveHandlers('kaptan-i-batak');
