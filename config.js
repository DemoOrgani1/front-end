(function (){
  'use strict';

  var session      = require("express-session"),
      RedisStore   = require('connect-redis')(session)

  module.exports = {
    // sameSite 'lax': the browser doesn't send the session cookie on cross-site POSTs, so another
    // site can't make a logged-in shopper's browser cancel their orders (or check out).
    session: {
      name: 'md.sid',
      secret: 'sooper secret',
      resave: false,
      saveUninitialized: true,
      cookie: {sameSite: 'lax'}
    },

    session_redis: {
      store: new RedisStore({host: "session-db"}),
      name: 'md.sid',
      secret: 'sooper secret',
      resave: false,
      saveUninitialized: true,
      cookie: {sameSite: 'lax'}
    }
  };
}());
