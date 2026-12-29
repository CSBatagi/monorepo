import { cupLiveHandlers } from '@/lib/mundialServer';

export const runtime = 'nodejs';

export const { GET, POST } = cupLiveHandlers('mundial-sezon-2');
