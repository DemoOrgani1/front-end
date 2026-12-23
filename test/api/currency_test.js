(function (){
  'use strict';

  var express    = require("express")
    , request    = require("request")
    , bodyParser = require("body-parser")
    , chai       = require("chai")
    , chaiHttp   = require("chai-http")
    , sinon      = require("sinon")
    , expect     = chai.expect
    , helpers    = require("../../helpers")
    , currency   = require("../../api/currency")
    , coupons    = require("../../api/coupons")
    , orders     = require("../../api/orders")

  function appWith(router, cookies, session) {
    var app = express();
    app.use(bodyParser.json());
    app.use(function (req, res, next) {
      req.cookies = cookies;
      req.session = session;
      next();
    });
    app.use(router);
    return app;
  }

  var TABLE = {"default": "USD", currencies: [
    {code: "USD", symbol: "$", rate: "1"}, {code: "EUR", symbol: "\u20ac", rate: "0.92"},
    {code: "GBP", symbol: "\u00a3", rate: "0.79"}, {code: "INR", symbol: "\u20b9", rate: "83"}]};

  describe("currency of a shopper", function() {
    it("comes from the session, then the cookie, else USD, and is always a supported code", function() {
      expect(helpers.currencyOf({session: {currency: "GBP"}, cookies: {currency: "EUR"}})).to.equal("GBP");
      expect(helpers.currencyOf({session: {}, cookies: {currency: "eur"}})).to.equal("EUR");
      expect(helpers.currencyOf({session: {}, cookies: {}})).to.equal("USD");
      expect(helpers.currencyOf({session: {currency: "JPY"}, cookies: {currency: "<x>"}})).to.equal("USD");
    });
  });

  describe("currency routes", function() {
    var getStub, putStub;

    before(function() {
      chai.use(chaiHttp);
    });

    afterEach(function() {
      if (getStub) { getStub.restore(); getStub = null; }
      if (putStub) { putStub.restore(); putStub = null; }
    });

    it("GET /currencies answers 502 when orders can't list them", function(done) {
      getStub = sinon.stub(request, "get", function (options, cb) { cb(new Error("ECONNREFUSED")); });
      chai.request(appWith(currency, {}, {})).get("/currencies").end(function (err, res) {
        expect(res).to.have.status(502);
        done();
      });
    });

    it("GET /currencies passes on the rates from orders", function(done) {
      getStub = sinon.stub(request, "get", function (options, cb) { cb(null, {statusCode: 200}, TABLE); });
      chai.request(appWith(currency, {}, {})).get("/currencies").end(function (err, res) {
        expect(res).to.have.status(200);
        expect(res.body).to.deep.equal(TABLE);
        expect(getStub.firstCall.args[0].uri).to.equal("http://orders/currencies");
        done();
      });
    });

    it("GET /currency is USD by default", function(done) {
      chai.request(appWith(currency, {}, {})).get("/currency").end(function (err, res) {
        expect(res.body).to.deep.equal({currency: "USD"});
        done();
      });
    });

    it("POST /currency remembers a supported currency in the session and a SameSite=Lax cookie", function(done) {
      var session = {};
      chai.request(appWith(currency, {}, session)).post("/currency").send({currency: "eur"}).end(function (err, res) {
        expect(res).to.have.status(200);
        expect(res.body).to.deep.equal({currency: "EUR"});
        expect(session.currency).to.equal("EUR");
        var cookie = res.headers["set-cookie"].join(";");
        expect(cookie).to.match(/currency=EUR/);
        expect(cookie).to.match(/SameSite=Lax/i);
        done();
      });
    });

    ["JPY", "", "<script>", null].forEach(function (code) {
      it("POST /currency refuses " + JSON.stringify(code), function(done) {
        var session = {};
        chai.request(appWith(currency, {}, session)).post("/currency").send({currency: code}).end(function (err, res) {
          expect(res).to.have.status(400);
          expect(session.currency).to.equal(undefined);
          done();
        });
      });
    });

    it("POST /currency also remembers it for the logged-in account", function(done) {
      putStub = sinon.stub(request, "put", function (options, cb) { cb(null, {statusCode: 200}, {currency: "GBP"}); });
      chai.request(appWith(currency, {logged_in: "abc"}, {customerId: "cust-1"})).post("/currency").send({currency: "GBP"})
        .end(function (err, res) {
          expect(res).to.have.status(200);
          var options = putStub.firstCall.args[0];
          expect(options.uri).to.equal("http://orders/currency-preferences/cust-1");
          expect(options.body).to.deep.equal({currency: "GBP"});
          done();
        });
    });

    it("POST /currency still applies the choice when saving it to the account fails", function(done) {
      putStub = sinon.stub(request, "put", function (options, cb) { cb(new Error("down")); });
      var session = {customerId: "cust-1"};
      chai.request(appWith(currency, {logged_in: "abc"}, session)).post("/currency").send({currency: "INR"})
        .end(function (err, res) {
          expect(res).to.have.status(200);
          expect(session.currency).to.equal("INR");
          done();
        });
    });
  });

  describe("currency after login", function() {
    var getStub, putStub;
    afterEach(function() {
      if (getStub) { getStub.restore(); getStub = null; }
      if (putStub) { putStub.restore(); putStub = null; }
    });

    function fakeRes() {
      return {cookies: {}, cookie: function (name, value) { this.cookies[name] = value; }};
    }

    it("brings back the account's currency", function(done) {
      getStub = sinon.stub(request, "get", function (options, cb) { cb(null, {statusCode: 200}, {currency: "GBP"}); });
      var req = {session: {}, cookies: {}}, res = fakeRes();
      currency.syncAfterLogin(req, res, "cust-1", function () {
        expect(req.session.currency).to.equal("GBP");
        expect(res.cookies.currency).to.equal("GBP");
        done();
      });
    });

    it("saves this browser's choice when the account has none", function(done) {
      getStub = sinon.stub(request, "get", function (options, cb) { cb(null, {statusCode: 200}, {currency: "USD"}); });
      putStub = sinon.stub(request, "put", function (options, cb) { cb(null, {statusCode: 200}); });
      var req = {session: {}, cookies: {currency: "EUR"}};
      currency.syncAfterLogin(req, fakeRes(), "cust-1", function () {
        expect(putStub.firstCall.args[0].body).to.deep.equal({currency: "EUR"});
        done();
      });
    });

    it("never blocks the login when orders is down", function(done) {
      getStub = sinon.stub(request, "get", function (options, cb) { cb(new Error("down")); });
      currency.syncAfterLogin({session: {}, cookies: {}}, fakeRes(), "cust-1", done);
    });
  });

  describe("orders are priced and placed in the shopper's currency", function() {
    var postStub, getStub;

    afterEach(function() {
      if (postStub) { postStub.restore(); postStub = null; }
      if (getStub) { getStub.restore(); getStub = null; }
    });

    it("the basket price quote", function(done) {
      postStub = sinon.stub(request, "post", function (options, cb) { cb(null, {statusCode: 200}, {currency: "EUR"}); });
      chai.request(appWith(coupons, {logged_in: "abc"}, {customerId: "cust-1", currency: "EUR"})).post("/pricing/quote").send({})
        .end(function (err, res) {
          expect(res).to.have.status(200);
          expect(postStub.firstCall.args[0].body.currency).to.equal("EUR");
          done();
        });
    });

    it("checkout, ignoring any currency or rate sent by the browser", function(done) {
      getStub = sinon.stub(request, "get", function (url, callback) {
        if (url === "http://user/customers/cust-1") {
          return callback(null, {statusCode: 200}, JSON.stringify({_links: {
            customer: {href: "http://user/customers/cust-1"},
            addresses: {href: "http://user/customers/cust-1/addresses"},
            cards: {href: "http://user/customers/cust-1/cards"}}}));
        }
        if (url === "http://user/customers/cust-1/addresses") {
          return callback(null, {statusCode: 200}, JSON.stringify({_embedded: {address: [
            {_links: {self: {href: "http://user/addresses/a1"}}}]}}));
        }
        return callback(null, {statusCode: 200}, JSON.stringify({_embedded: {card: [
          {_links: {self: {href: "http://user/cards/c1"}}}]}}));
      });
      postStub = sinon.stub(request, "post", function (options, cb) { cb(null, {statusCode: 201}, {id: "order-1"}); });
      chai.request(appWith(orders, {logged_in: "abc", currency: "INR"}, {customerId: "cust-1"})).post("/orders")
        .send({currency: "USD", exchangeRate: 1000})
        .end(function (err, res) {
          expect(res).to.have.status(201);
          var body = postStub.firstCall.args[0].body;
          expect(body.currency).to.equal("INR");
          expect(body).to.not.have.property("exchangeRate");
          done();
        });
    });
  });
}());
