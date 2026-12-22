import type { InLoopApi, SampleApi, UiEvent } from '../../shared/ipc.js';

/** What the meeting room asks of the app: the real bridge, or the sample's. */
export type RoomApi = Pick<
  InLoopApi,
  | 'addToCalendar'
  | 'answer'
  | 'audio'
  | 'charter'
  | 'fakeMic'
  | 'getVoice'
  | 'go'
  | 'jobAction'
  | 'leave'
  | 'listProjects'
  | 'meetingFloor'
  | 'nativeVoice'
  | 'onEvent'
  | 'playLine'
  | 'putBack'
  | 'retryBuild'
  | 'say'
  | 'setSpeaking'
  | 'setVoice'
  | 'showingPage'
  | 'startMeeting'
  | 'stopSpeaking'
  | 'workList'
>;

const NOT_HERE = "That isn't part of the sample.";

/**
 * The room's bridge for the sample meeting (ADR-147). The room is the real one; only what it
 * talks to differs: every move goes to the sample, which has no loop behind it. Nothing here
 * reaches the microphone, the camera, a project or a saved setting.
 */
export function sampleRoom(
  app: Pick<InLoopApi, 'getVoice' | 'onEvent'> & { sample: SampleApi },
  onEnded: (finished: boolean) => void,
): RoomApi {
  const { sample } = app;
  let pinned = '';
  return {
    startMeeting: () => sample.start(),
    leave: () => sample.leave(),
    onEvent: (fn) =>
      app.onEvent((e: UiEvent) => {
        if (e.type !== 'sample') return;
        if ('event' in e) fn(e.event);
        else onEnded(e.ended.finished);
      }),
    getVoice: () => app.getVoice(),
    // For this sample only: the saved setting stays as it was.
    setVoice: async (v) => {
      if (v.presenter) await sample.act({ do: 'presenter', style: v.presenter });
      return app.getVoice();
    },
    say: (text, target, id) =>
      sample.act({ do: 'say', text, ...(target && { target }), ...(id && { id }) }),
    answer: (answer) => sample.act({ do: 'answer', answer }),
    go: (go) => sample.act({ do: 'go', go }),
    stopSpeaking: () => sample.act({ do: 'stop' }),
    setSpeaking: (on) => sample.act({ do: 'speaking', on }),
    playLine: (text) => sample.act({ do: 'play', text }),
    showingPage: (page) => sample.act({ do: 'page', page }),
    workList: () => sample.work(),
    // The shell isn't listening, so this only carries what they clicked. Looking doesn't count.
    nativeVoice: {
      hold: () => undefined,
      setTarget: (at) => {
        const pin = at?.includes('"pinned":true') ? at : '';
        if (pin === pinned) return;
        pinned = pin;
        void sample.act({ do: 'point', at: pin || null }).catch(() => undefined);
      },
    },
    putBack: async () => ({ ok: false, why: 'unknown', message: NOT_HERE }),
    addToCalendar: () => Promise.reject(new Error(NOT_HERE)),
    audio: async () => '',
    fakeMic: async () => null,
    listProjects: async () => [],
  };
}
