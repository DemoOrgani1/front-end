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

  var ORDER = "6b28f29aca03a80007bbd1fb";
  var LOGGED_IN = {logged_in: "abc"};
  var SESSION = {customerId: "cust-1", id: "sess-1"};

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

  describe("returns: POST /orders/:id/returns", function() {
    var postStub;

    before(function() {
      chai.use(chaiHttp);
    });

    afterEach(function() {
      if (postStub) { postStub.restore(); postStub = null; }
    });

    function ordersReplies(status, body) {
      postStub = sinon.stub(request, "post", function (options, cb) { cb(null, {statusCode: status}, body); });
    }

    function send(app, body) {
      return chai.request(app).post("/orders/" + ORDER + "/returns").set("Content-Type", "application/json")
        .send(body);
    }

    var REFUND = {type: "REFUND", reason: "Too small", lines: [{itemId: "holy", quantity: 1}]};

    it("passes on only the return, for the customer in the session", function(done) {
      ordersReplies(201, {id: ORDER + "-R1", status: "REQUESTED"});
      send(appWith(orders, LOGGED_IN, SESSION), {type: "REFUND", reason: "Too small", customerId: "someone-else",
          lines: [{itemId: "holy", quantity: 1, unitPrice: 0.01}], refundAmount: 999})
        .end(function (err, res) {
          expect(res).to.have.status(201);
          expect(res.body.id).to.equal(ORDER + "-R1");
          var options = postStub.args[0][0];
          expect(options.uri).to.match(new RegExp("/orders/" + ORDER + "/returns$"));
          expect(options.body).to.deep.equal({customerId: "cust-1", type: "REFUND", reason: "Too small",
                                              lines: [{itemId: "holy", quantity: 1}]});
          done();
        });
    });

    it("needs a login, JSON and an order id", function(done) {
      ordersReplies(201, {});
      chai.request(appWith(orders, {}, {})).post("/orders/" + ORDER + "/returns").send(REFUND)
        .end(function (err, res) {
          expect(res).to.have.status(401);
          chai.request(appWith(orders, LOGGED_IN, SESSION)).post("/orders/" + ORDER + "/returns")
            .type("form").send({type: "REFUND"}).end(function (err, res) {
              expect(res).to.have.status(415);
              chai.request(appWith(orders, LOGGED_IN, SESSION)).post("/orders/not-an-id/returns")
                .set("Content-Type", "application/json").send(REFUND).end(function (err, res) {
                  expect(res).to.have.status(404);
                  expect(postStub.called).to.equal(false);
                  done();
                });
            });
        });
    });

    it("refuses malformed returns without asking orders", function(done) {
      ordersReplies(201, {});
      var app = appWith(orders, LOGGED_IN, SESSION);
      var bad = [
        {type: "EXCHANGE", lines: [{itemId: "holy", quantity: 1}]},
        {type: "REFUND", lines: []},
        {type: "REFUND"},
        {type: "REFUND", lines: [{itemId: "holy", quantity: 0}]},
        {type: "REFUND", lines: [{itemId: "holy", quantity: 1.5}]},
        {type: "REFUND", lines: [{itemId: 5, quantity: 1}]},
        {type: "REFUND", lines: [{itemId: "holy", quantity: 99999999999}]},
        {type: "REFUND", lines: [{itemId: "holy", quantity: 1001}]},
        {type: "REFUND", reason: new Array(502).join("x"), lines: [{itemId: "holy", quantity: 1}]}
      ];
      var pending = bad.length;
      bad.forEach(function (body) {
        send(app, body).end(function (err, res) {
          expect(res).to.have.status(400);
          if (--pending === 0) {
            expect(postStub.called).to.equal(false);
            done();
          }
        });
      });
    });

    it("passes on orders' reasons for refusing", function(done) {
      ordersReplies(409, {message: "Holy is out of stock. Ask for a refund instead."});
      send(appWith(orders, LOGGED_IN, SESSION), {type: "REPLACEMENT", lines: [{itemId: "holy", quantity: 1}]})
        .end(function (err, res) {
          expect(res).to.have.status(409);
          expect(res.body.message).to.equal("Holy is out of stock. Ask for a refund instead.");
          done();
        });
    });

    it("never shows the shopper a framework error from orders", function(done) {
      ordersReplies(400, {message: "Could not read document: Numeric value (99999999999) out of range of int through "
                          + "reference chain: works.weave.socks.orders.resources.NewReturnRequest[\"lines\"]"});
      send(appWith(orders, LOGGED_IN, SESSION), REFUND).end(function (err, res) {
        expect(res).to.have.status(400);
        expect(res.body.message).to.equal("These items can't be returned.");
        done();
      });
    });

    it("hides another customer's order and survives orders being down", function(done) {
      ordersReplies(404, {});
      send(appWith(orders, LOGGED_IN, SESSION), REFUND).end(function (err, res) {
        expect(res).to.have.status(404);
        postStub.restore();
        postStub = sinon.stub(request, "post", function (options, cb) { cb(new Error("ECONNREFUSED")); });
        send(appWith(orders, LOGGED_IN, SESSION), REFUND).end(function (err, res) {
          expect(res).to.have.status(502);
          done();
        });
      });
    });

    it("does not let shoppers mark a return received", function(done) {
      ordersReplies(200, {});
      chai.request(appWith(orders, LOGGED_IN, SESSION)).post("/returns/" + ORDER + "-R1/receive").send({})
        .end(function (err, res) {
          expect(res.status).to.be.within(400, 404);
          expect(postStub.called).to.equal(false);
          done();
        });
    });
  });

  describe("returns: POST /orders/:id/returns/:returnId/cancel", function() {
    var postStub;

    afterEach(function() {
      if (postStub) { postStub.restore(); postStub = null; }
    });

    function cancel(app, path) {
      return chai.request(app).post(path).set("Content-Type", "application/json").send({customerId: "someone-else"});
    }

    it("cancels for the session customer only", function(done) {
      postStub = sinon.stub(request, "post", function (o, cb) { cb(null, {statusCode: 200}, {status: "CANCELLED"}); });
      cancel(appWith(orders, LOGGED_IN, SESSION), "/orders/" + ORDER + "/returns/" + ORDER + "-R2/cancel")
        .end(function (err, res) {
          expect(res).to.have.status(200);
          expect(res.body.status).to.equal("CANCELLED");
          var options = postStub.args[0][0];
          expect(options.uri).to.match(new RegExp("/orders/" + ORDER + "/returns/" + ORDER + "-R2/cancel$"));
          expect(options.body).to.deep.equal({customerId: "cust-1"});
          done();
        });
    });

    it("needs a login and JSON, and refuses ids that don't belong together", function(done) {
      postStub = sinon.stub(request, "post", function (o, cb) { cb(null, {statusCode: 200}, {}); });
      cancel(appWith(orders, {}, {}), "/orders/" + ORDER + "/returns/" + ORDER + "-R1/cancel").end(function (err, res) {
        expect(res).to.have.status(401);
        chai.request(appWith(orders, LOGGED_IN, SESSION)).post("/orders/" + ORDER + "/returns/" + ORDER + "-R1/cancel")
          .type("form").send({}).end(function (err, res) {
            expect(res).to.have.status(415);
            cancel(appWith(orders, LOGGED_IN, SESSION), "/orders/" + ORDER + "/returns/aaaaaaaaaaaaaaaaaaaaaaaa-R1/cancel")
              .end(function (err, res) {
                expect(res).to.have.status(404);
                expect(postStub.called).to.equal(false);
                done();
              });
          });
      });
    });

    it("passes on why a return can't be cancelled", function(done) {
      postStub = sinon.stub(request, "post", function (o, cb) {
        cb(null, {statusCode: 409}, {message: "We have already received this return, so it can't be cancelled."});
      });
      cancel(appWith(orders, LOGGED_IN, SESSION), "/orders/" + ORDER + "/returns/" + ORDER + "-R1/cancel")
        .end(function (err, res) {
          expect(res).to.have.status(409);
          expect(res.body.message).to.match(/already received/);
          done();
        });
    });
  });

  /* The browser helpers in public/js/client.js, loaded on their own, as in order_tracking_test.js. */
  function clientHelpers() {
    var fs = require("fs"), path = require("path"), vm = require("vm");
    var sandbox = {console: {log: function () {}}};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../public/js/client.js"), "utf8"), sandbox);
    // In the browser the currency table is loaded with jQuery; here the built-in USD-only table stands in.
    sandbox.currencyTable = sandbox.CURRENCY_FALLBACK;
    return sandbox;
  }

  describe("returns: labels and request body (public/js/client.js)", function() {
    var client = clientHelpers();

    it("labels the four return statuses", function() {
      expect(client.returnStatusLabel("REQUESTED").text).to.equal("Requested");
      expect(client.returnStatusLabel("RECEIVED").text).to.equal("Received");
      expect(client.returnStatusLabel("REFUNDED").text).to.equal("Refunded");
      expect(client.returnStatusLabel("REPLACEMENT_SHIPPED").text).to.equal("Replacement shipped");
    });

    it("labels and explains cancelled and expired returns, and the window on shipped orders", function() {
      expect(client.returnStatusLabel("CANCELLED").text).to.equal("Cancelled");
      expect(client.returnStatusLabel("EXPIRED").text).to.equal("Expired");
      expect(client.returnNote({type: "REPLACEMENT", status: "CANCELLED"}))
        .to.equal("You cancelled this return. The socks set aside for your replacement went back into stock. "
                  + "You can ask again while the return window is open.");
      expect(client.returnNote({type: "REFUND", status: "EXPIRED"}))
        .to.match(/^This return expired: nothing arrived within 14 days/);
      expect(client.shippedReturnNote()).to.equal("Once this order is delivered you can return or replace items for 30 days.");
    });

    it("titles a return by type and number of socks", function() {
      expect(client.returnTitle({type: "REFUND", lines: [{quantity: 2}, {quantity: 1}]})).to.equal("Refund for 3 socks");
      expect(client.returnTitle({type: "REPLACEMENT", lines: [{quantity: 1}]})).to.equal("Replacement for 1 sock");
    });

    it("says where a return stands", function() {
      expect(client.returnNote({type: "REFUND", status: "REQUESTED"})).to.match(/refund is paid once they arrive/);
      expect(client.returnNote({type: "REPLACEMENT", status: "REQUESTED"})).to.match(/set aside/);
      expect(client.returnNote({type: "REFUND", status: "RECEIVED", refundStatus: "PENDING", refundAmount: 9,
                                currency: "USD"}))
        .to.equal("We received your socks. A refund of $9.00 for your items is being processed. Shipping is not refunded.");
      expect(client.returnNote({type: "REFUND", status: "REFUNDED", refundStatus: "REFUNDED", refundAmount: 9,
                                currency: "USD", refundedAt: "2026-12-22T10:00:00.000+0000"}))
        .to.match(/A refund of \$9.00 for your items was issued on 2026-12-22 10:00:00/);
      expect(client.returnNote({type: "REFUND", status: "RECEIVED", refundStatus: "PENDING", refundAmount: 9,
                                currency: "USD", pointsGivenBack: 142}))
        .to.match(/The 142 loyalty points you spent on them were returned to you\.$/);
      expect(client.returnNote({type: "REFUND", status: "REFUNDED", refundStatus: "NOT_REQUIRED", pointsGivenBack: 500}))
        .to.equal("We received your socks. The 500 loyalty points you spent on them were returned to you.");
      expect(client.returnNote({type: "REPLACEMENT", status: "REPLACEMENT_SHIPPED",
                                completedAt: "2026-12-22T10:00:00.000+0000"}))
        .to.equal("We received your socks and sent your replacement on 2026-12-22 10:00:00.");
    });

    it("sends only the lines with a whole quantity above 0, and a trimmed reason", function() {
      expect(client.returnRequestBody("REFUND", "  too small ", {holy: "2", crew: "0", argyle: "1.5"}))
        .to.deep.equal({type: "REFUND", reason: "too small", lines: [{itemId: "holy", quantity: 2}]});
      expect(client.returnRequestBody("REPLACEMENT", "", {holy: 1}))
        .to.deep.equal({type: "REPLACEMENT", lines: [{itemId: "holy", quantity: 1}]});
      expect(client.returnRequestBody("REFUND", "", {holy: "0"})).to.equal(null);
    });

    it("links points taken back for a return to its order", function() {
      var ORDER_ID = "6b28f29aca03a80007bbd1fb";
      expect(client.loyaltyMovement({orderId: ORDER_ID + "-R2", type: "CLAWBACK"}))
        .to.deep.equal({orderId: ORDER_ID, label: "Taken back: socks returned"});
      expect(client.loyaltyMovement({orderId: ORDER_ID + "-R2", type: "RETURN"}))
        .to.deep.equal({orderId: ORDER_ID, label: "Given back: socks returned"});
      expect(client.loyaltyMovement({orderId: ORDER_ID, type: "CLAWBACK"}))
        .to.deep.equal({orderId: ORDER_ID, label: "Taken back: order cancelled"});
      expect(client.loyaltyMovement({orderId: ORDER_ID, type: "EARN"}).label).to.equal("Earned on an order");
    });
  });

  describe("returns: GET /orders/:id/returns", function() {
    var getStub;

    afterEach(function() {
      if (getStub) { getStub.restore(); getStub = null; }
    });

    function ordersReplies(status, body) {
      getStub = sinon.stub(request, "get", function (url, cb) { cb(null, {statusCode: status}, JSON.stringify(body)); });
    }

    it("asks orders for the session customer's returns", function(done) {
      ordersReplies(200, {returns: [{id: ORDER + "-R1", status: "RECEIVED"}], returnable: true,
                          remaining: {holy: 2}});
      chai.request(appWith(orders, LOGGED_IN, SESSION)).get("/orders/" + ORDER + "/returns?customerId=someone-else")
        .end(function (err, res) {
          expect(res).to.have.status(200);
          expect(res.body.returns[0].status).to.equal("RECEIVED");
          expect(res.body.remaining.holy).to.equal(2);
          expect(getStub.args[0][0]).to.match(new RegExp("/orders/" + ORDER + "/returns\\?customerId=cust-1$"));
          done();
        });
    });

    it("is not mistaken for an order id, needs a login and hides other customers' orders", function(done) {
      ordersReplies(404, {});
      chai.request(appWith(orders, {}, {})).get("/orders/" + ORDER + "/returns").end(function (err, res) {
        expect(res).to.have.status(401);
        chai.request(appWith(orders, LOGGED_IN, SESSION)).get("/orders/" + ORDER + "/returns")
          .end(function (err, res) {
            expect(res).to.have.status(404);
            expect(res.body.message).to.equal("Order not found.");
            done();
          });
      });
    });
  });
}());
