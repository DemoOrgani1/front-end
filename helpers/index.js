(function (){
  'use strict';

  var request = require("request");
  var helpers = {};

  /* Public: errorHandler is a middleware that handles your errors
   *
   * Example:
   *
   * var app = express();
   * app.use(helpers.errorHandler);
   * */

  helpers.errorHandler = function(err, req, res, next) {
    var ret = {
      message: err.message,
      error:   err
    };
    res.
      status(err.status || 500).
      send(ret);
  };

  /* Parses a JSON response body from another service. Returns null instead of throwing when the
   * body isn't JSON (an HTML error page, an empty body), so a failing service can't crash the
   * process from inside a request callback. Already-parsed objects are returned as they are. */
  helpers.parseJson = function(body) {
    if (body !== null && typeof body === "object") {
      return body;
    }
    if (typeof body !== "string" || body === "") {
      return null;
    }
    try {
      return JSON.parse(body);
    } catch (e) {
      return null;
    }
  };

  /* An error for a service that answered with something unusable; reported as 502 Bad Gateway. */
  helpers.upstreamError = function(service, statusCode) {
    var err = new Error("The " + service + " service is not available right now.");
    err.status = 502;
    err.upstreamStatus = statusCode;
    return err;
  };

  /* The shop's currencies (orders prices and charges in them; see GET /currencies for the rates). */
  helpers.CURRENCIES = ["USD", "EUR", "GBP", "INR"];

  /* A supported currency code (upper-cased), or null. */
  helpers.validCurrency = function(code) {
    if (typeof code !== "string") {
      return null;
    }
    var upper = code.trim().toUpperCase();
    return helpers.CURRENCIES.indexOf(upper) >= 0 ? upper : null;
  };

  /* The shopper's currency: chosen this visit (session), else remembered by the browser (cookie), else USD.
   * Only ever a supported code, so it is safe to pass to orders. */
  helpers.currencyOf = function(req) {
    return helpers.validCurrency(req.session && req.session.currency)
      || helpers.validCurrency(req.cookies && req.cookies.currency)
      || "USD";
  };

  /* Loyalty points a shopper asks to spend, from a request body: 0 when not given, the number when it is a
   * whole number from 0 up, null for anything else (a string, a fraction, a negative, an object such as
   * {"$gt": 0}), which the routes refuse with 400. orders caps it at the balance and the items. */
  helpers.MAX_POINTS = 1000000000;
  helpers.pointsFrom = function(body) {
    if (!body || body.points === undefined || body.points === null) {
      return 0;
    }
    var points = body.points;
    if (typeof points !== "number" || !isFinite(points) || Math.floor(points) !== points || points < 0
        || points > helpers.MAX_POINTS) {
      return null;
    }
    return points;
  };

  /* Remembers the currency for the visit and, for a year, in the browser. */
  helpers.rememberCurrency = function(req, res, code) {
    if (req.session) {
      req.session.currency = code;
    }
    res.cookie("currency", code, {maxAge: 365 * 24 * 3600 * 1000, sameSite: "lax"});
  };

  helpers.sessionMiddleware = function(err, req, res, next) {
    if(!req.cookies.logged_in) {
      res.session.customerId = null;
    }
  };

  /* Responds with the given body and status 200 OK  */
  helpers.respondSuccessBody = function(res, body) {
    helpers.respondStatusBody(res, 200, body);
  }

  /* Public: responds with the given body and status
   *
   * res        - response object to use as output
   * statusCode - the HTTP status code to set to the response
   * body       - (string) the body to yield to the response
   */
  helpers.respondStatusBody = function(res, statusCode, body) {
    res.writeHeader(statusCode);
    res.write(body);
    res.end();
  }

  /* Responds with the given statusCode */
  helpers.respondStatus = function(res, statusCode) {
    res.writeHeader(statusCode);
    res.end();
  }

  // list of invalid redirect paths
  const denylist = ['//'];

  const isInvalidRedirectPath = (redirectPath) => {
    return denylist.some((denylistItem) => redirectPath.includes(denylistItem));
  }

  /* Rewrites and redirects any url that doesn't end with a slash. */
  helpers.rewriteSlash = function(req, res, next) {
    if(req.url.substr(-1) == '/' && req.url.length > 1){
     var redirectPath = req.url.slice(0, -1);

     if (isInvalidRedirectPath(redirectPath)) {
       res.status(400).send('invalid URL to redirect to');
     }else {
       console.log("redirecting")
       res.redirect(301, redirectPath );
     }
   }
   else
       next();
  }

  /* Public: performs an HTTP GET request to the given URL
   *
   * url  - the URL where the external service can be reached out
   * res  - the response object where the external service's output will be yield
   * next - callback to be invoked in case of error. If there actually is an error
   *        this function will be called, passing the error object as an argument
   *
   * Examples:
   *
   * app.get("/users", function(req, res) {
   *   helpers.simpleHttpRequest("http://api.example.org/users", res, function(err) {
   *     res.send({ error: err });
   *     res.end();
   *   });
   * });
   */
  helpers.simpleHttpRequest = function(url, res, next) {
    request.get(url, function(error, response, body) {
      if (error) return next(error);
      helpers.respondSuccessBody(res, body);
    }.bind({res: res}));
  }

  /* TODO: Add documentation */
  helpers.getCustomerId = function(req, env) {
    // Check if logged in. Get customer Id
    var logged_in = req.cookies.logged_in;

    // TODO REMOVE THIS, SECURITY RISK
    if (env == "development" && req.query.custId != null) {
      return req.query.custId;
    }

    if (!logged_in) {
      if (!req.session.id) {
        throw new Error("User not logged in.");
      }
      // Use Session ID instead
      return req.session.id;
    }

    return req.session.customerId;
  }
  module.exports = helpers;
}());
