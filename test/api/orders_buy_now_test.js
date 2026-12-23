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

  var SOCK = "3395a43e-2d88-40de-b95f-e00e1502085b";

  describe("POST /orders/buy-now", function() {
    var getStub, postStub, ordersReply;

    before(function() {
      chai.use(chaiHttp);
    });

    beforeEach(function() {
      ordersReply = {status: 201, body: {id: "order-1"}};
      // customer, then address and card lookups on the user service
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
        if (url === "http://user/customers/cust-1/cards") {
          return callback(null, {statusCode: 200}, JSON.stringify({_embedded: {card: [
            {_links: {self: {href: "http://user/cards/c1"}}}]}}));
        }
        return callback(new Error("unexpected GET " + url));
      });
      postStub = sinon.stub(request, "post", function (options, callback) {
        callback(null, {statusCode: ordersReply.status}, ordersReply.body);
      });
    });

    afterEach(function() {
      getStub.restore();
      postStub.restore();
    });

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

    function loggedIn() {
      return appWith({logged_in: "abc", currency: "EUR"}, {customerId: "cust-1"});
    }

    function noCartsCalls() {
      getStub.args.concat(postStub.args).forEach(function (args) {
        var url = typeof args[0] === "string" ? args[0] : args[0].uri;
        expect(url).to.not.contain("carts");
      });
    }

    it("orders the sock as a line item with coupon, points and the shopper's currency, never the basket", function(done) {
      chai.request(loggedIn()).post("/orders/buy-now")
        .send({id: SOCK, quantity: 3, coupon: " save10 ", points: 50, currency: "INR", items: "http://evil/items"})
        .end(function (err, res) {
          expect(res).to.have.status(201);
          expect(postStub.calledOnce).to.equal(true);
          var options = postStub.firstCall.args[0];
          expect(options.uri).to.equal("http://orders/orders");
          expect(options.body.lineItems).to.deep.equal([{itemId: SOCK, quantity: 3}]);
          expect(options.body).to.not.have.property("items");
          expect(options.body.coupon).to.equal("save10");
          expect(options.body.points).to.equal(50);
          expect(options.body.currency).to.equal("EUR");   // from the cookie, never the request
          expect(options.body.address).to.equal("http://user/addresses/a1");
          expect(options.body.card).to.equal("http://user/cards/c1");
          noCartsCalls();
          done();
        });
    });

    it("buys one when no quantity is given", function(done) {
      chai.request(loggedIn()).post("/orders/buy-now").send({id: SOCK}).end(function (err, res) {
        expect(res).to.have.status(201);
        expect(postStub.firstCall.args[0].body.lineItems).to.deep.equal([{itemId: SOCK, quantity: 1}]);
        done();
      });
    });

    it("passes orders' refusal (e.g. out of stock) on with its message", function(done) {
      ordersReply = {status: 406, body: {message: "Only 1 of Colourful left."}};
      chai.request(loggedIn()).post("/orders/buy-now").send({id: SOCK, quantity: 2}).end(function (err, res) {
        expect(res).to.have.status(406);
        expect(JSON.parse(res.text).message).to.equal("Only 1 of Colourful left.");
        done();
      });
    });

    it("needs a login (401) and asks nobody when logged out", function(done) {
      chai.request(appWith({}, {})).post("/orders/buy-now").send({id: SOCK, quantity: 1}).end(function (err, res) {
        expect(res).to.have.status(401);
        expect(getStub.called || postStub.called).to.equal(false);
        done();
      });
    });

    it("refuses a non-JSON request (what a cross-site form can send) with 415", function(done) {
      chai.request(loggedIn()).post("/orders/buy-now")
        .set("Content-Type", "application/x-www-form-urlencoded").send("id=" + SOCK + "&quantity=1")
        .end(function (err, res) {
          expect(res).to.have.status(415);
          expect(postStub.called).to.equal(false);
          done();
        });
    });

    [0, -1, 1.5, "2", null, true, {"$gt": 0}].forEach(function (quantity) {
      it("refuses quantity " + JSON.stringify(quantity) + " with 400", function(done) {
        chai.request(loggedIn()).post("/orders/buy-now").send({id: SOCK, quantity: quantity})
          .end(function (err, res) {
            expect(res).to.have.status(400);
            expect(res.body.message).to.contain("Quantity");
            expect(postStub.called).to.equal(false);
            done();
          });
      });
    });

    [undefined, "", "../stock/release", "a/b", {"$ne": null}].forEach(function (id) {
      it("refuses sock id " + JSON.stringify(id) + " with 400", function(done) {
        chai.request(loggedIn()).post("/orders/buy-now").send({id: id, quantity: 1}).end(function (err, res) {
          expect(res).to.have.status(400);
          expect(postStub.called).to.equal(false);
          done();
        });
      });
    });

    it("refuses points that aren't a whole number with 400", function(done) {
      chai.request(loggedIn()).post("/orders/buy-now").send({id: SOCK, quantity: 1, points: -5})
        .end(function (err, res) {
          expect(res).to.have.status(400);
          expect(postStub.called).to.equal(false);
          done();
        });
    });
  });
}());
