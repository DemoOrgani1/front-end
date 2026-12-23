(function (){
  'use strict';

  var express    = require("express")
    , request    = require("request")
    , bodyParser = require("body-parser")
    , chai       = require("chai")
    , chaiHttp   = require("chai-http")
    , sinon      = require("sinon")
    , expect     = chai.expect
    , staff      = require("../../api/staff")

  var ORDER = "6b28f29aca03a80007bbd1fb";

  function appWith(session) {
    var app = express();
    app.use(bodyParser.json());
    app.use(function (req, res, next) {
      req.cookies = {};
      req.session = session;
      next();
    });
    app.use(staff);
    return app;
  }

  function json(req) {
    return req.set("Content-Type", "application/json");
  }

  describe("staff returns page api", function() {
    var getStub, postStub, savedPassword, savedToken;

    before(function() {
      chai.use(chaiHttp);
    });

    beforeEach(function() {
      savedPassword = process.env.STAFF_PASSWORD;
      savedToken = process.env.INTERNAL_TOKEN;
      process.env.STAFF_PASSWORD = "staff-pass";
      process.env.INTERNAL_TOKEN = "s3cret";
      staff.resetThrottle();
    });

    afterEach(function() {
      if (savedPassword === undefined) { delete process.env.STAFF_PASSWORD; } else { process.env.STAFF_PASSWORD = savedPassword; }
      if (savedToken === undefined) { delete process.env.INTERNAL_TOKEN; } else { process.env.INTERNAL_TOKEN = savedToken; }
      if (getStub) { getStub.restore(); getStub = null; }
      if (postStub) { postStub.restore(); postStub = null; }
    });

    it("is off when no staff password is set", function(done) {
      delete process.env.STAFF_PASSWORD;
      var app = appWith({staff: true});
      json(chai.request(app).post("/staff/login")).send({password: ""}).end(function (err, res) {
        expect(res).to.have.status(503);
        chai.request(app).get("/staff/returns").end(function (err, res) {
          expect(res).to.have.status(503);
          chai.request(app).get("/staff/session").end(function (err, res) {
            expect(res.body).to.deep.equal({enabled: false, staff: false});
            done();
          });
        });
      });
    });

    it("signs in with the staff password only", function(done) {
      var session = {};
      json(chai.request(appWith(session)).post("/staff/login")).send({password: "wrong"}).end(function (err, res) {
        expect(res).to.have.status(401);
        expect(session.staff).to.equal(undefined);
        json(chai.request(appWith(session)).post("/staff/login")).send({password: "staff-pass"}).end(function (err, res) {
          expect(res).to.have.status(200);
          expect(session.staff).to.equal(true);
          done();
        });
      });
    });

    it("refuses a non-JSON sign-in (what a cross-site form can send)", function(done) {
      chai.request(appWith({})).post("/staff/login").type("form").send({password: "staff-pass"})
        .end(function (err, res) {
          expect(res).to.have.status(415);
          done();
        });
    });

    it("locks out after 5 wrong passwords, even for the right one", function(done) {
      var app = appWith({});
      var tries = 0;
      (function next() {
        if (tries === 5) {
          return json(chai.request(app).post("/staff/login")).send({password: "staff-pass"}).end(function (err, res) {
            expect(res).to.have.status(429);
            done();
          });
        }
        tries++;
        json(chai.request(app).post("/staff/login")).send({password: "guess" + tries}).end(function (err, res) {
          expect(res).to.have.status(401);
          next();
        });
      }());
    });

    it("needs a staff sign-in for the returns list and receiving", function(done) {
      getStub = sinon.stub(request, "get", function (o, cb) { cb(null, {statusCode: 200}, "[]"); });
      postStub = sinon.stub(request, "post", function (o, cb) { cb(null, {statusCode: 200}, {}); });
      var app = appWith({customerId: "cust-1"});
      chai.request(app).get("/staff/returns").end(function (err, res) {
        expect(res).to.have.status(401);
        json(chai.request(app).post("/staff/returns/" + ORDER + "-R1/receive")).send({}).end(function (err, res) {
          expect(res).to.have.status(401);
          expect(getStub.called || postStub.called).to.equal(false);
          done();
        });
      });
    });

    it("lists returns waiting to arrive, sending the internal token", function(done) {
      getStub = sinon.stub(request, "get", function (o, cb) {
        cb(null, {statusCode: 200}, JSON.stringify([{id: ORDER + "-R1", status: "REQUESTED"}]));
      });
      chai.request(appWith({staff: true})).get("/staff/returns").end(function (err, res) {
        expect(res).to.have.status(200);
        expect(res.body[0].id).to.equal(ORDER + "-R1");
        var options = getStub.args[0][0];
        expect(options.uri).to.match(/\/returns\?status=REQUESTED$/);
        expect(options.headers).to.deep.equal({"X-Internal-Token": "s3cret"});
        done();
      });
    });

    it("says so when orders refuses the internal token", function(done) {
      getStub = sinon.stub(request, "get", function (o, cb) { cb(null, {statusCode: 401}, "{}"); });
      chai.request(appWith({staff: true})).get("/staff/returns").end(function (err, res) {
        expect(res).to.have.status(502);
        expect(res.body.message).to.match(/internal token/);
        done();
      });
    });

    it("marks a return received with its damaged socks", function(done) {
      postStub = sinon.stub(request, "post", function (o, cb) {
        cb(null, {statusCode: 200}, {id: ORDER + "-R1", status: "REFUNDED"});
      });
      json(chai.request(appWith({staff: true})).post("/staff/returns/" + ORDER + "-R1/receive"))
        .send({damaged: ["holy"], extra: "ignored"}).end(function (err, res) {
          expect(res).to.have.status(200);
          expect(res.body.status).to.equal("REFUNDED");
          var options = postStub.args[0][0];
          expect(options.uri).to.match(new RegExp("/returns/" + ORDER + "-R1/receive$"));
          expect(options.body).to.deep.equal({damaged: ["holy"]});
          expect(options.headers).to.deep.equal({"X-Internal-Token": "s3cret"});
          done();
        });
    });

    it("refuses bad return ids and damaged lists without asking orders", function(done) {
      postStub = sinon.stub(request, "post", function (o, cb) { cb(null, {statusCode: 200}, {}); });
      var app = appWith({staff: true});
      json(chai.request(app).post("/staff/returns/..%2forders%2fx%2fship/receive")).send({}).end(function (err, res) {
        expect(res).to.have.status(404);
        json(chai.request(app).post("/staff/returns/" + ORDER + "-R1/receive")).send({damaged: [{"$ne": 1}]})
          .end(function (err, res) {
            expect(res).to.have.status(400);
            expect(postStub.called).to.equal(false);
            done();
          });
      });
    });

    it("passes on orders' reasons, not framework errors", function(done) {
      postStub = sinon.stub(request, "post", function (o, cb) {
        cb(null, {statusCode: 409}, {message: "This return has already been received."});
      });
      json(chai.request(appWith({staff: true})).post("/staff/returns/" + ORDER + "-R1/receive")).send({})
        .end(function (err, res) {
          expect(res).to.have.status(409);
          expect(res.body.message).to.equal("This return has already been received.");
          postStub.restore();
          postStub = sinon.stub(request, "post", function (o, cb) {
            cb(null, {statusCode: 400}, {message: "Could not read document: works.weave.socks..."});
          });
          json(chai.request(appWith({staff: true})).post("/staff/returns/" + ORDER + "-R1/receive")).send({})
            .end(function (err, res) {
              expect(res.body.message).to.equal("This return can't be received.");
              done();
            });
        });
    });
  });
}());
