// Shared by the room (server) and the player (browser): where playback should be
// at a given server time. `at` may lie in the near future (episode countdown).
export const positionAt = (play, now) =>
  play.playing ? play.pos + (Math.max(0, now - play.at) / 1000) * play.rate : play.pos;
