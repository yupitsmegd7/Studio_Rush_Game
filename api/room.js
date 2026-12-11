import {forwardRoomRequest, STUDIO_RUSH_ORIGIN} from '../server/room-gateway.js';

export default {
  fetch(request) {
    return forwardRoomRequest(request, STUDIO_RUSH_ORIGIN);
  }
};
