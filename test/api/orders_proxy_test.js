(function (){
  'use strict';

  var express    = require("express")
    , request    = require("request")
    , bodyParser = require("body-parser")
    , chai       = require("chai")
    , chaiHttp   = require("chai-http")
    , sinon      = require("sinon")
    , expect     = chai.expect
    , orders     = require("../../api/orders")

  var ORDER = "57a98d98e4b00679b4a830af";
  var LOGGED_IN = {logged_in: "abc"};
  var SESSION = {customerId: "cust-1", id: "sess-1"};

  function appWith(cookies, session) {
    var app = express();
    app.use(bodyParser.json());
    app.use(function (req, res, next) {
      req.cookies = cookies;
      req.session = session;
      next();
    });
    app.use(orders);
    return app;
  }

  describe("GET /orders/:id (one of the shopper's own orders)", function() {
    var getStub;

    before(function() {
      chai.use(chaiHttp);
    });

    afterEach(function() {
      if (getStub) { getStub.restore(); getStub = null; }
    });

    function ordersReplies(status, body) {
      getStub = sinon.stub(request, "get", function (url, cb) { cb(null, {statusCode: status}, body); });
    }

    it("returns the shopper's own order as JSON, fetched without the query string", function(done) {
      ordersReplies(200, JSON.stringify({id: ORDER, customerId: "cust-1", status: "CONFIRMED"}));
      chai.request(appWith(LOGGED_IN, SESSION)).get("/orders/" + ORDER + "?x=1").end(function(err, res) {
        expect(res).to.have.status(200);
        expect(res.body.status).to.equal("CONFIRMED");
        expect(getStub.firstCall.args[0]).to.equal("http://orders/orders/" + ORDER);
        done();
      });
    });

    it("hides another customer's order (404, same as a missing one)", function(done) {
      ordersReplies(200, JSON.stringify({id: ORDER, customerId: "someone-else", status: "CONFIRMED",
                                         address: {street: "secret"}}));
      chai.request(appWith(LOGGED_IN, SESSION)).get("/orders/" + ORDER).end(function(err, res) {
        expect(res).to.have.status(404);
        expect(res.body).to.deep.equal({message: "Order not found."});
        done();
      });
    });

    it("needs a login and never asks orders when logged out", function(done) {
      ordersReplies(200, "{}");
      chai.request(appWith({}, {})).get("/orders/" + ORDER).end(function(err, res) {
        expect(res).to.have.status(401);
        expect(getStub.called).to.equal(false);
        done();
      });
    });

    it("answers 404 when orders has no such order", function(done) {
      ordersReplies(404, "");
      chai.request(appWith(LOGGED_IN, SESSION)).get("/orders/" + ORDER).end(function(err, res) {
        expect(res).to.have.status(404);
        done();
      });
    });

    it("answers 502 instead of crashing when orders sends something that isn't JSON", function(done) {
      ordersReplies(500, "<html>Whitelabel Error Page</html>");
      chai.request(appWith(LOGGED_IN, SESSION)).get("/orders/" + ORDER).end(function(err, res) {
        expect(res).to.have.status(502);
        done();
      });
    });

    it("answers 502 when orders can't be reached", function(done) {
      getStub = sinon.stub(request, "get", function (url, cb) { cb(new Error("ECONNREFUSED")); });
      chai.request(appWith(LOGGED_IN, SESSION)).get("/orders/" + ORDER).end(function(err, res) {
        expect(res).to.have.status(502);
        done();
      });
    });

    ["/orders/%2e%2e/coupons",
     "/orders/%2E%2E/coupons/search/code?code=SAVE10",
     "/orders/..%2fcoupons",
     "/orders/search/customerId?custId=someone-else",
     "/orders/abc/def",
     "/orders/ABCDEF0123456789abcdef01"].forEach(function (path) {
      it("refuses " + path, function(done) {
        ordersReplies(200, "{}");
        chai.request(appWith(LOGGED_IN, SESSION)).get(path).end(function(err, res) {
          expect(res).to.have.status(404);
          expect(getStub.called).to.equal(false);
          done();
        });
      });

      it("refuses " + path + " when logged out too (404)", function(done) {
        ordersReplies(200, "{}");
        chai.request(appWith({}, {})).get(path).end(function(err, res) {
          expect(res).to.have.status(404);
          expect(getStub.called).to.equal(false);
          done();
        });
      });
    });
  });

  describe("POST /orders/:id/cancel cross-site protection", function() {
    var postStub;

    afterEach(function() {
      if (postStub) { postStub.restore(); postStub = null; }
    });

    ["application/x-www-form-urlencoded", "text/plain", "multipart/form-data; boundary=x"].forEach(function (type) {
      it("refuses a " + type.split(";")[0] + " request (what a cross-site form can send) with 415", function(done) {
        postStub = sinon.stub(request, "post", function (options, cb) { cb(null, {statusCode: 200}, {}); });
        chai.request(appWith(LOGGED_IN, SESSION)).post("/orders/" + ORDER + "/cancel")
          .set("Content-Type", type).send("customerId=x")
          .end(function(err, res) {
            expect(res).to.have.status(415);
            expect(postStub.called).to.equal(false);
            done();
          });
      });
    });
  });

  /* The services behind front-end can fail in any way; none of it may take the process down. */
  describe("a failing service never crashes front-end", function() {
    var http = require("http")
      , endpoints = require("../../api/endpoints")
      , user = require("../../api/user")
      , server, saved = {};

    // A stand-in for orders and user that answers every request with an HTML error page.
    before(function(done) {
      server = http.createServer(function (req, res) {
        res.writeHead(500, {"Content-Type": "text/html"});
        res.end("<html>Internal Server Error</html>");
      }).listen(0, function () {
        var base = "http://127.0.0.1:" + server.address().port;
        ["ordersUrl", "customersUrl", "loginUrl"].forEach(function (key) { saved[key] = endpoints[key]; });
        endpoints.ordersUrl = base;
        endpoints.customersUrl = base + "/customers";
        endpoints.loginUrl = base + "/login";
        done();
      });
    });

    after(function(done) {
      Object.keys(saved).forEach(function (key) { endpoints[key] = saved[key]; });
      server.close(done);
    });

    function withErrors(router) {
      var app = express();
      app.use(bodyParser.json());
      app.use(function (req, res, next) {
        req.cookies = LOGGED_IN;
        req.session = {customerId: "cust-1", id: "sess-1"};
        next();
      });
      app.use(router);
      app.use(function (err, req, res, next) { res.status(err.status || 500).json({message: err.message}); });
      return app;
    }

    it("order history: an error response, not a crash", function(done) {
      chai.request(withErrors(orders)).get("/orders").end(function(err, res) {
        expect(res).to.have.status(502);
        done();
      });
    });

    it("checkout: an error response when the customer lookup fails", function(done) {
      chai.request(withErrors(orders)).post("/orders").send({}).end(function(err, res) {
        expect(res).to.have.status(502);
        done();
      });
    });

    it("saved card and address: no card/address instead of a crash", function(done) {
      chai.request(withErrors(user)).get("/card").end(function(err, res) {
        expect(res).to.have.status(200);
        expect(JSON.parse(res.text)).to.deep.equal({status_code: 500});
        chai.request(withErrors(user)).get("/address").end(function(err, res) {
          expect(res).to.have.status(200);
          expect(JSON.parse(res.text)).to.deep.equal({status_code: 500});
          done();
        });
      });
    });

    it("login: 401 when user answers with something unusable", function(done) {
      server.removeAllListeners("request");
      server.on("request", function (req, res) {
        res.writeHead(200, {"Content-Type": "text/html"});
        res.end("<html>not json</html>");
      });
      chai.request(withErrors(user)).get("/login").set("Authorization", "Basic dXNlcjpwYXNzd29yZA==")
        .end(function(err, res) {
        expect(res).to.have.status(401);
        done();
      });
    });
  });

  describe("helpers.parseJson", function() {
    var helpers = require("../../helpers");
    it("returns null for anything that isn't JSON", function() {
      expect(helpers.parseJson("<html>")).to.equal(null);
      expect(helpers.parseJson("")).to.equal(null);
      expect(helpers.parseJson(undefined)).to.equal(null);
      expect(helpers.parseJson('{"a":1}')).to.deep.equal({a: 1});
      expect(helpers.parseJson({a: 1})).to.deep.equal({a: 1});
    });
  });
}());
