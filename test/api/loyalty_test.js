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
    , loyalty    = require("../../api/loyalty")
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

  var LOGGED_IN = {logged_in: "abc"};
  var SESSION = {customerId: "cust-1", id: "sess-1"};
  var STATUS = {customerId: "cust-1", balance: 1250, balanceValue: 12.5, currency: "USD", recent: []};
  var INVALID_POINTS = [-1, 1.5, "500", {"$gt": 0}, true, [100], 1e12];

  describe("helpers.pointsFrom", function() {
    it("is 0 when no points are given", function() {
      expect(helpers.pointsFrom(undefined)).to.equal(0);
      expect(helpers.pointsFrom({})).to.equal(0);
      expect(helpers.pointsFrom({points: null})).to.equal(0);
    });

    it("accepts whole numbers from 0 up", function() {
      expect(helpers.pointsFrom({points: 0})).to.equal(0);
      expect(helpers.pointsFrom({points: 500})).to.equal(500);
    });

    INVALID_POINTS.forEach(function (bad) {
      it("refuses " + JSON.stringify(bad), function() {
        expect(helpers.pointsFrom({points: bad})).to.equal(null);
      });
    });
  });

  describe("loyalty api", function() {
    var getStub;

    before(function() {
      chai.use(chaiHttp);
    });

    beforeEach(function() {
      getStub = sinon.stub(request, "get", function (options, cb) { cb(null, {statusCode: 200}, STATUS); });
    });

    afterEach(function() {
      getStub.restore();
    });

    it("refuses GET /loyalty when logged out, without asking orders", function(done) {
      chai.request(appWith(loyalty, {}, {})).get("/loyalty").end(function (err, res) {
        expect(res).to.have.status(401);
        expect(getStub.called).to.equal(false);
        done();
      });
    });

    it("returns the session customer's points, ignoring any customer in the query", function(done) {
      chai.request(appWith(loyalty, LOGGED_IN, SESSION)).get("/loyalty?customerId=someone-else").end(function (err, res) {
        expect(res).to.have.status(200);
        expect(res.body).to.deep.equal(STATUS);
        expect(getStub.firstCall.args[0].uri).to.equal("http://orders/loyalty/cust-1?currency=USD");
        done();
      });
    });

    it("hides orders failures behind a generic 502", function(done) {
      getStub.restore();
      getStub = sinon.stub(request, "get", function (options, cb) { cb(null, {statusCode: 500}, {message: "NPE"}); });
      chai.request(appWith(loyalty, LOGGED_IN, SESSION)).get("/loyalty").end(function (err, res) {
        expect(res).to.have.status(502);
        expect(res.body.message).to.not.contain("NPE");
        done();
      });
    });

    it("answers 502 when orders can't be reached", function(done) {
      getStub.restore();
      getStub = sinon.stub(request, "get", function (options, cb) { cb(new Error("ECONNREFUSED")); });
      chai.request(appWith(loyalty, LOGGED_IN, SESSION)).get("/loyalty").end(function (err, res) {
        expect(res).to.have.status(502);
        done();
      });
    });
  });

  describe("points in the basket price", function() {
    var postStub;

    beforeEach(function() {
      postStub = sinon.stub(request, "post", function (options, cb) { cb(null, {statusCode: 200}, {total: 1}); });
    });

    afterEach(function() {
      postStub.restore();
    });

    it("forwards the points for the session customer", function(done) {
      chai.request(appWith(coupons, LOGGED_IN, SESSION)).post("/pricing/quote").send({points: 500})
        .end(function (err, res) {
          expect(res).to.have.status(200);
          expect(postStub.firstCall.args[0].body).to.deep.equal({customerId: "cust-1",
            items: "http://carts/carts/cust-1/items", currency: "USD", points: 500});
          done();
        });
    });

    it("refuses points when logged out", function(done) {
      chai.request(appWith(coupons, {}, {id: "sess-1"})).post("/pricing/quote").send({points: 500})
        .end(function (err, res) {
          expect(res).to.have.status(401);
          expect(postStub.called).to.equal(false);
          done();
        });
    });

    INVALID_POINTS.forEach(function (bad) {
      it("refuses points " + JSON.stringify(bad) + " without asking orders", function(done) {
        chai.request(appWith(coupons, LOGGED_IN, SESSION)).post("/pricing/quote").send({points: bad})
          .end(function (err, res) {
            expect(res).to.have.status(400);
            expect(postStub.called).to.equal(false);
            done();
          });
      });
    });
  });

  describe("POST /orders points forwarding", function() {
    var getStub, postStub;

    beforeEach(function() {
      getStub = sinon.stub(request, "get", function (url, callback) {
        if (url === "http://user/customers/cust-1") {
          return callback(null, {statusCode: 200}, JSON.stringify({_links: {
            customer:  {href: "http://user/customers/cust-1"},
            addresses: {href: "http://user/customers/cust-1/addresses"},
            cards:     {href: "http://user/customers/cust-1/cards"}
          }}));
        }
        if (url === "http://user/customers/cust-1/addresses") {
          return callback(null, {statusCode: 200}, JSON.stringify({_embedded: {address: [
            {_links: {self: {href: "http://user/addresses/a1"}}}]}}));
        }
        return callback(null, {statusCode: 200}, JSON.stringify({_embedded: {card: [
          {_links: {self: {href: "http://user/cards/c1"}}}]}}));
      });
      postStub = sinon.stub(request, "post", function (options, callback) {
        callback(null, {statusCode: 201}, {id: "order-1"});
      });
    });

    afterEach(function() {
      getStub.restore();
      postStub.restore();
    });

    it("forwards whole points to the orders service", function(done) {
      chai.request(appWith(orders, LOGGED_IN, {customerId: "cust-1"})).post("/orders").send({points: 700})
        .end(function (err, res) {
          expect(res).to.have.status(201);
          expect(postStub.firstCall.args[0].body.points).to.equal(700);
          done();
        });
    });

    it("leaves points out when none or 0 are given", function(done) {
      chai.request(appWith(orders, LOGGED_IN, {customerId: "cust-1"})).post("/orders").send({points: 0})
        .end(function (err, res) {
          expect(res).to.have.status(201);
          expect(postStub.firstCall.args[0].body).to.not.have.property("points");
          done();
        });
    });

    it("passes on why the points can't be used", function(done) {
      postStub.restore();
      postStub = sinon.stub(request, "post", function (options, callback) {
        callback(null, {statusCode: 406}, {message: "You no longer have enough points for this order."});
      });
      chai.request(appWith(orders, LOGGED_IN, {customerId: "cust-1"})).post("/orders").send({points: 700})
        .end(function (err, res) {
          expect(res).to.have.status(406);
          expect(res.text).to.contain("no longer have enough points");
          done();
        });
    });

    INVALID_POINTS.forEach(function (bad) {
      it("refuses points " + JSON.stringify(bad) + " before looking anything up", function(done) {
        chai.request(appWith(orders, LOGGED_IN, {customerId: "cust-1"})).post("/orders").send({points: bad})
          .end(function (err, res) {
            expect(res).to.have.status(400);
            expect(getStub.called).to.equal(false);
            expect(postStub.called).to.equal(false);
            done();
          });
      });
    });
  });
}());
