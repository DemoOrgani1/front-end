(function (){
  'use strict';

  var express    = require("express")
    , request    = require("request")
    , bodyParser = require("body-parser")
    , chai       = require("chai")
    , chaiHttp   = require("chai-http")
    , sinon      = require("sinon")
    , fs         = require("fs")
    , path       = require("path")
    , vm         = require("vm")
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

  /* The browser helpers in public/js/client.js, loaded on their own (the file only declares functions and
   * variables at load time), so the status labels and the step tracker's data can be checked without a browser. */
  function clientHelpers() {
    var sandbox = {console: {log: function () {}}};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../public/js/client.js"), "utf8"), sandbox);
    return sandbox;
  }

  describe("order tracking: GET /orders/:id", function() {
    var getStub;

    before(function() {
      chai.use(chaiHttp);
    });

    afterEach(function() {
      if (getStub) { getStub.restore(); getStub = null; }
    });

    function ordersReplies(status, body) {
      getStub = sinon.stub(request, "get", function (url, cb) { cb(null, {statusCode: status}, JSON.stringify(body)); });
    }

    it("passes every step's date through to the shopper", function(done) {
      ordersReplies(200, {id: ORDER, customerId: "cust-1", status: "DELIVERED",
                          date: "2026-12-18T09:00:00.000+0000", confirmedAt: "2026-12-18T09:00:02.000+0000",
                          shippedAt: "2026-12-18T09:30:00.000+0000", deliveredAt: "2026-12-21T09:30:00.000+0000"});
      chai.request(appWith(orders, LOGGED_IN, SESSION)).get("/orders/" + ORDER).end(function (err, res) {
        expect(res).to.have.status(200);
        expect(res.body.status).to.equal("DELIVERED");
        expect(res.body.confirmedAt).to.equal("2026-12-18T09:00:02.000+0000");
        expect(res.body.shippedAt).to.equal("2026-12-18T09:30:00.000+0000");
        expect(res.body.deliveredAt).to.equal("2026-12-21T09:30:00.000+0000");
        done();
      });
    });

    it("shows a failed checkout's reason", function(done) {
      ordersReplies(200, {id: ORDER, customerId: "cust-1", status: "CANCELLED", cancelReason: "Payment declined",
                          refundStatus: "NOT_REQUIRED"});
      chai.request(appWith(orders, LOGGED_IN, SESSION)).get("/orders/" + ORDER).end(function (err, res) {
        expect(res).to.have.status(200);
        expect(res.body.cancelReason).to.equal("Payment declined");
        done();
      });
    });

    it("still hides other customers' orders, whatever their status", function(done) {
      ordersReplies(200, {id: ORDER, customerId: "someone-else", status: "PENDING"});
      chai.request(appWith(orders, LOGGED_IN, SESSION)).get("/orders/" + ORDER).end(function (err, res) {
        expect(res).to.have.status(404);
        done();
      });
    });

    it("does not let shoppers mark an order delivered", function(done) {
      var postStub = sinon.stub(request, "post", function (options, cb) { cb(null, {statusCode: 200}, {}); });
      chai.request(appWith(orders, LOGGED_IN, SESSION)).post("/orders/" + ORDER + "/deliver").send({})
        .end(function (err, res) {
          try {
            expect(res.status).to.be.within(400, 404);
            var deliverCalls = postStub.args.filter(function (args) {
              return String((args[0] && args[0].uri) || args[0]).indexOf("/deliver") > -1;
            });
            expect(deliverCalls.length).to.equal(0);
          } finally {
            postStub.restore();
          }
          done();
        });
    });
  });

  describe("order tracking: status labels and steps (public/js/client.js)", function() {
    var client = clientHelpers();

    it("labels all five statuses", function() {
      expect(client.orderStatusLabel("PENDING").text).to.equal("Pending");
      expect(client.orderStatusLabel("CONFIRMED").text).to.equal("Confirmed");
      expect(client.orderStatusLabel("SHIPPED").text).to.equal("Shipped");
      expect(client.orderStatusLabel("DELIVERED").text).to.equal("Delivered");
      expect(client.orderStatusLabel("CANCELLED").text).to.equal("Cancelled");
    });

    it("counts an order without a status as shipped", function() {
      expect(client.orderStatusLabel(undefined).text).to.equal("Shipped");
      var steps = client.orderSteps({date: "2016-01-01T00:00:00.000+0000"});
      expect(steps.map(function (s) { return s.reached; })).to.deep.equal([true, true, true, false]);
      expect(steps[2].current).to.equal(true);
    });

    it("dates each step reached and marks the current one", function() {
      var steps = client.orderSteps({status: "SHIPPED", date: "d0", confirmedAt: "d1", shippedAt: "d2"});
      expect(steps.map(function (s) { return s.text; })).to.deep.equal(["Pending", "Confirmed", "Shipped", "Delivered"]);
      expect(steps.map(function (s) { return s.date; })).to.deep.equal(["d0", "d1", "d2", null]);
      expect(steps.map(function (s) { return s.current; })).to.deep.equal([false, false, true, false]);
    });

    it("has no steps for a cancelled order (the page shows why instead)", function() {
      expect(client.orderSteps({status: "CANCELLED"})).to.equal(null);
    });

    it("tells a failed checkout apart from an order the shopper cancelled", function() {
      var failed = {status: "CANCELLED", cancelReason: "Payment declined", refundStatus: "NOT_REQUIRED"};
      var cancelled = {status: "CANCELLED", cancelReason: "Cancelled by you", confirmedAt: "d1", refundStatus: "REFUNDED"};
      expect(client.checkoutFailed(failed)).to.equal(true);
      expect(client.checkoutFailed(cancelled)).to.equal(false);
      expect(client.orderListLabel(failed).text).to.equal("Cancelled \u00b7 Payment declined");
      expect(client.orderListLabel(cancelled).text).to.equal("Cancelled \u00b7 Refunded");
    });
  });
}());
