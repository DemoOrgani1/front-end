(function (){
  'use strict';

  var express    = require("express")
    , request    = require("request")
    , bodyParser = require("body-parser")
    , chai       = require("chai")
    , chaiHttp   = require("chai-http")
    , sinon      = require("sinon")
    , expect     = chai.expect
    , membership = require("../../api/membership")
    , coupons    = require("../../api/coupons")

  /* An app with the session/cookies the real server would provide. */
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

  var LOGGED_IN = {logged_in: "abc"};
  var SESSION = {customerId: "cust-1", id: "sess-1"};
  var STATUS = {customerId: "cust-1", premium: true, premiumSavings: 6.79, totalSavings: 8.41, memberOrders: 1};

  describe("membership api", function() {
    var getStub, putStub, delStub;

    before(function() {
      chai.use(chaiHttp);
    });

    beforeEach(function() {
      getStub = sinon.stub(request, "get", function (options, cb) { cb(null, {statusCode: 200}, STATUS); });
      putStub = sinon.stub(request, "put", function (options, cb) { cb(null, {statusCode: 200}, STATUS); });
      delStub = sinon.stub(request, "del", function (options, cb) { cb(null, {statusCode: 200}, STATUS); });
    });

    afterEach(function() {
      getStub.restore();
      putStub.restore();
      delStub.restore();
    });

    ["get", "post", "delete"].forEach(function (method) {
      it("refuses " + method.toUpperCase() + " /membership when logged out", function(done) {
        chai.request(appWith(membership, {}, {}))[method]("/membership").end(function (err, res) {
          expect(res).to.have.status(401);
          expect(getStub.called || putStub.called || delStub.called).to.equal(false);
          done();
        });
      });
    });

    it("GET returns the session customer's status", function(done) {
      chai.request(appWith(membership, LOGGED_IN, SESSION)).get("/membership?customerId=someone-else").end(function (err, res) {
        expect(res).to.have.status(200);
        expect(res.body).to.deep.equal(STATUS);
        expect(getStub.firstCall.args[0].uri).to.equal("http://orders/memberships/cust-1?currency=USD");
        done();
      });
    });

    it("POST joins for the session customer, ignoring any customer in the body", function(done) {
      chai.request(appWith(membership, LOGGED_IN, SESSION)).post("/membership").send({customerId: "someone-else"})
        .end(function (err, res) {
          expect(res).to.have.status(200);
          expect(putStub.firstCall.args[0].uri).to.equal("http://orders/memberships/cust-1?currency=USD");
          done();
        });
    });

    it("DELETE cancels for the session customer", function(done) {
      chai.request(appWith(membership, LOGGED_IN, SESSION)).delete("/membership").end(function (err, res) {
        expect(res).to.have.status(200);
        expect(delStub.firstCall.args[0].uri).to.equal("http://orders/memberships/cust-1?currency=USD");
        done();
      });
    });

    it("hides orders failures behind a generic 502", function(done) {
      getStub.restore();
      getStub = sinon.stub(request, "get", function (options, cb) { cb(null, {statusCode: 500}, {message: "NPE", trace: "x"}); });
      chai.request(appWith(membership, LOGGED_IN, SESSION)).get("/membership").end(function (err, res) {
        expect(res).to.have.status(502);
        expect(res.body.message).to.not.contain("NPE");
        done();
      });
    });
  });

  describe("pricing api", function() {
    var postStub;
    var PRICING = {subtotal: 18, premium: true, memberDiscount: 1.8, discount: 0, shipping: 0, total: 16.2, savings: 6.79};

    beforeEach(function() {
      postStub = sinon.stub(request, "post", function (options, cb) { cb(null, {statusCode: 200}, PRICING); });
    });

    afterEach(function() {
      postStub.restore();
    });

    it("prices the logged-in customer's cart with their id and coupon", function(done) {
      chai.request(appWith(coupons, LOGGED_IN, SESSION)).post("/pricing/quote").send({coupon: " save10 ", customerId: "someone-else"})
        .end(function (err, res) {
          expect(res).to.have.status(200);
          expect(res.body).to.deep.equal(PRICING);
          var options = postStub.firstCall.args[0];
          expect(options.uri).to.equal("http://orders/pricing/quote");
          expect(options.body).to.deep.equal({customerId: "cust-1", items: "http://carts/carts/cust-1/items", coupon: "save10",
                                              currency: "USD"});
          done();
        });
    });

    it("prices a logged-out shopper's session cart as a non-member", function(done) {
      chai.request(appWith(coupons, {}, {id: "sess-1"})).post("/pricing/quote").send({})
        .end(function (err, res) {
          expect(res).to.have.status(200);
          expect(postStub.firstCall.args[0].body).to.deep.equal({items: "http://carts/carts/sess-1/items", currency: "USD"});
          done();
        });
    });

    it("refuses a coupon when logged out", function(done) {
      chai.request(appWith(coupons, {}, {id: "sess-1"})).post("/pricing/quote").send({coupon: "SAVE10"})
        .end(function (err, res) {
          expect(res).to.have.status(401);
          expect(postStub.called).to.equal(false);
          done();
        });
    });

    it("marks a refused basket so the page keeps the coupon", function(done) {
      postStub.restore();
      postStub = sinon.stub(request, "post", function (options, cb) {
        cb(null, {statusCode: 406}, {message: "Each item in your basket needs a quantity of at least 1.",
          exception: "works.weave.socks.orders.services.InvalidBasketException"});
      });
      chai.request(appWith(coupons, LOGGED_IN, SESSION)).post("/pricing/quote").send({coupon: "SAVE10"})
        .end(function (err, res) {
          expect(res).to.have.status(406);
          expect(res.body).to.deep.equal({message: "Each item in your basket needs a quantity of at least 1.", reason: "basket"});
          done();
        });
    });

    it("passes a coupon refusal message through", function(done) {
      postStub.restore();
      postStub = sinon.stub(request, "post", function (options, cb) {
        cb(null, {statusCode: 406}, {message: "This coupon requires a minimum order of $25.00.", exception: "x"});
      });
      chai.request(appWith(coupons, LOGGED_IN, SESSION)).post("/pricing/quote").send({coupon: "FIVEOFF"})
        .end(function (err, res) {
          expect(res).to.have.status(406);
          expect(res.body).to.deep.equal({message: "This coupon requires a minimum order of $25.00."});
          done();
        });
    });
  });
}());
