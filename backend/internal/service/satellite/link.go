package satellite

import (
	"bytes"
	"context"

	"crypto/tls"

	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"time"

	"github.com/google/uuid"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/peer"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/wrapperspb"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

const serviceName = "infranexus.satellite.v1.Link"
const maxFrame = 16 << 20

type empty struct{}
type identity = domain.SatelliteIdentity

// Every method has its own strict request type. Only enrollment can omit a client certificate.
func method[Q, R any](name string, auth domain.SatelliteTrust, fn func(context.Context, identity, Q) (R, error)) grpc.MethodDesc {
	return grpc.MethodDesc{MethodName: name, Handler: func(_ any, ctx context.Context, decode func(any) error, _ grpc.UnaryServerInterceptor) (any, error) {
		ctx, stop := context.WithTimeout(ctx, 15*time.Second)
		defer stop()
		var caller identity
		if auth != nil {
			p, ok := peer.FromContext(ctx)
			if !ok {
				return nil, status.Error(codes.Unauthenticated, "peer")
			}
			info, ok := p.AuthInfo.(credentials.TLSInfo)
			if !ok {
				return nil, status.Error(codes.Unauthenticated, "tls")
			}
			var err error
			caller, err = auth.Authenticate(ctx, info.State)
			if err != nil {
				return nil, status.Error(codes.Unauthenticated, "identity")
			}
		}
		var frame wrapperspb.BytesValue
		if err := decode(&frame); err != nil {
			return nil, status.Error(codes.InvalidArgument, "frame")
		}
		var q Q
		dec := json.NewDecoder(bytes.NewReader(frame.Value))
		dec.DisallowUnknownFields()
		if auth == nil && len(frame.Value) > 16384 || dec.Decode(&q) != nil || dec.Decode(new(any)) != io.EOF {
			return nil, status.Error(codes.InvalidArgument, "payload")
		}
		out, err := fn(ctx, caller, q)
		if err != nil {
			if _, ok := errors.AsType[*apperr.DomainError](err); ok {
				return nil, status.Error(codes.FailedPrecondition, "rejected")
			}
			return nil, status.Error(codes.Unavailable, "retry")
		}
		raw, err := json.Marshal(out)
		if err != nil {
			return nil, status.Error(codes.Internal, "response")
		}
		return wrapperspb.Bytes(raw), nil
	}}
}
func Serve(ctx context.Context, l net.Listener, cfg *tls.Config, t domain.SatelliteTrust, p domain.RemotePollService, log *slog.Logger, receivers ...domain.PassiveService) {
	ServeOps(ctx, l, cfg, t, p, log, nil, receivers...)
}
func ServeOps(ctx context.Context, l net.Listener, cfg *tls.Config, t domain.SatelliteTrust, p domain.RemotePollService, log *slog.Logger, ops domain.OpsService, receivers ...domain.PassiveService) {
	srv := grpc.NewServer(grpc.Creds(credentials.NewTLS(cfg)), grpc.MaxRecvMsgSize(maxFrame), grpc.MaxSendMsgSize(maxFrame), grpc.MaxConcurrentStreams(64))
	srv.RegisterService(&grpc.ServiceDesc{ServiceName: serviceName, HandlerType: (*domain.SatelliteTrust)(nil), Methods: []grpc.MethodDesc{
		method("Submit", nil, func(c context.Context, _ identity, q domain.SatelliteRequest) (uuid.UUID, error) {
			return t.Submit(c, q)
		}),
		method("Claim", nil, func(c context.Context, _ identity, q domain.CertificateClaim) (domain.CertificateReply, error) {
			return t.Claim(c, q)
		}),
		method("Renew", t, func(c context.Context, i identity, q []byte) ([]byte, error) { return t.Renew(c, i, q) }),
		method("Operate", t, func(c context.Context, i identity, q domain.OpsRequest) (domain.OpsReply, error) {
			if ops == nil {
				return domain.OpsReply{}, nil
			}
			return ops.Exchange(c, i, q)
		}),
		method("Heartbeat", t, func(c context.Context, i identity, q domain.Heartbeat) (empty, error) {
			return empty{}, t.Heartbeat(c, i, q)
		}),
		method("PassiveGrants", t, func(c context.Context, i identity, _ empty) ([]domain.PassiveGrant, error) {
			if len(receivers) == 0 {
				return nil, nil
			}
			return receivers[0].Grants(c, i)
		}),
		method("SyncAssignments", t, func(c context.Context, i identity, _ empty) ([]domain.SatelliteAssignment, error) {
			return p.Assignments(c, i)
		}),
		method("Begin", t, p.Begin),
		method("Lease", t, p.Lease),
		method("UploadBatch", t, func(c context.Context, i identity, q []domain.SatelliteUpload) ([]receipt, error) {
			return accept(c, p, i, q, receivers...)
		}),
	}}, t)
	stop := context.AfterFunc(ctx, srv.Stop)
	defer stop()
	if err := srv.Serve(l); err != nil && ctx.Err() == nil {
		log.ErrorContext(ctx, "Satellite listener failed", "event", "satellite.listener_failed", "component", "satellite")
	}
}
func call[R any](ctx context.Context, c *grpc.ClientConn, name string, q any) (R, error) {
	var out R
	raw, err := json.Marshal(q)
	if err != nil {
		return out, err
	}
	ctx, stop := context.WithTimeout(ctx, 15*time.Second)
	defer stop()
	var reply wrapperspb.BytesValue
	if err = c.Invoke(ctx, "/"+serviceName+"/"+name, wrapperspb.Bytes(raw), &reply, grpc.MaxCallRecvMsgSize(maxFrame), grpc.MaxCallSendMsgSize(maxFrame)); err != nil {
		return out, err
	}
	err = json.Unmarshal(reply.Value, &out)
	return out, err
}
