package main

import (
	"encoding/json"
	"fmt"
	"github.com/hyperledger/fabric-contract-api-go/contractapi"
)

type LifecycleContract struct {
	contractapi.Contract
}

type GPSLog struct {
	IPFSHash  string `json:"ipfsHash"`
	Timestamp int64  `json:"timestamp"`
}

type Delivery struct {
	OrderID        string   `json:"orderId"`
	AssignedUAV    string   `json:"assignedUAV"`
	Patient        string   `json:"patient"`
	DroneStation   string   `json:"droneStation"`
	Status         string   `json:"status"` // DISPATCHED/IN_FLIGHT/DELIVERED/DEVIATED
	StartedAt      int64    `json:"startedAt"`
	DeliveredAt    int64    `json:"deliveredAt"`
	SLADeadline    int64    `json:"slaDeadline"`
	WithinSLA      bool     `json:"withinSLA"`
	GPSLogs        []GPSLog `json:"gpsLogs"`
	GPSUpdateCount int      `json:"gpsUpdateCount"`
	Deviated       bool     `json:"deviated"`
}

func (c *LifecycleContract) CreateDelivery(ctx contractapi.TransactionContextInterface,
	orderID string, uavID string, patient string, slaDeadline int64) error {

	existing, _ := ctx.GetStub().GetState("DEL_" + orderID)
	if existing != nil {
		return fmt.Errorf("delivery %s already exists", orderID)
	}
	ts, _ := ctx.GetStub().GetTxTimestamp()
	caller, _ := ctx.GetClientIdentity().GetMSPID()
	d := Delivery{
		OrderID:      orderID,
		AssignedUAV:  uavID,
		Patient:      patient,
		DroneStation: caller,
		Status:       "DISPATCHED",
		StartedAt:    ts.Seconds,
		SLADeadline:  slaDeadline,
		GPSLogs:      []GPSLog{},
	}
	data, _ := json.Marshal(d)
	return ctx.GetStub().PutState("DEL_"+orderID, data)
}

func (c *LifecycleContract) SetInFlight(ctx contractapi.TransactionContextInterface, orderID string) error {
	data, err := ctx.GetStub().GetState("DEL_" + orderID)
	if err != nil || data == nil {
		return fmt.Errorf("delivery not found")
	}
	var d Delivery
	json.Unmarshal(data, &d)
	if d.Status != "DISPATCHED" {
		return fmt.Errorf("delivery not in DISPATCHED state")
	}
	d.Status = "IN_FLIGHT"
	updated, _ := json.Marshal(d)
	return ctx.GetStub().PutState("DEL_"+orderID, updated)
}

// LogGPS writes one GPS point under its own composite key GPS~<orderID>~<seq>.
//
// The previous implementation did a read-modify-write of DEL_<orderID> and
// appended to an in-record array. That made every GPS point for an order a
// write to the SAME key, so two points inside one block were an MVCC
// read-write conflict and one was rejected at validation — capping per-order
// GPS throughput at ~1 write per block regardless of cluster size. It was also
// O(n^2) per delivery, because the growing GPSLogs array was re-marshalled on
// every write.
//
// Reading DEL_<orderID> without writing it back puts the key in the read set
// only, so concurrent LogGPS calls on one order no longer conflict.
func (c *LifecycleContract) LogGPS(ctx contractapi.TransactionContextInterface,
	orderID string, seq string, ipfsHash string) error {

	data, err := ctx.GetStub().GetState("DEL_" + orderID)
	if err != nil || data == nil {
		return fmt.Errorf("delivery not found")
	}
	var d Delivery
	if err := json.Unmarshal(data, &d); err != nil {
		return fmt.Errorf("corrupt delivery record: %s", err)
	}
	if d.Status != "IN_FLIGHT" {
		return fmt.Errorf("UAV not in flight")
	}

	ts, _ := ctx.GetStub().GetTxTimestamp()
	entry, _ := json.Marshal(GPSLog{IPFSHash: ipfsHash, Timestamp: ts.Seconds})

	key, err := ctx.GetStub().CreateCompositeKey("GPS", []string{orderID, seq})
	if err != nil {
		return fmt.Errorf("composite key error: %s", err)
	}
	return ctx.GetStub().PutState(key, entry)
}

// GetGPSLog rebuilds the audit trail from the per-point composite keys.
// Replaces reading d.GPSLogs.
func (c *LifecycleContract) GetGPSLog(ctx contractapi.TransactionContextInterface,
	orderID string) ([]GPSLog, error) {

	iter, err := ctx.GetStub().GetStateByPartialCompositeKey("GPS", []string{orderID})
	if err != nil {
		return nil, err
	}
	defer iter.Close()

	logs := []GPSLog{}
	for iter.HasNext() {
		kv, err := iter.Next()
		if err != nil {
			return nil, err
		}
		var g GPSLog
		if err := json.Unmarshal(kv.Value, &g); err != nil {
			return nil, err
		}
		logs = append(logs, g)
	}
	return logs, nil
}

// GetGPSCount derives the point count on read. GPSUpdateCount used to be
// incremented inside LogGPS — that increment was the write causing the hotspot.
func (c *LifecycleContract) GetGPSCount(ctx contractapi.TransactionContextInterface,
	orderID string) (int, error) {

	iter, err := ctx.GetStub().GetStateByPartialCompositeKey("GPS", []string{orderID})
	if err != nil {
		return 0, err
	}
	defer iter.Close()
	n := 0
	for iter.HasNext() {
		if _, err := iter.Next(); err != nil {
			return 0, err
		}
		n++
	}
	return n, nil
}

func (c *LifecycleContract) FlagDeviation(ctx contractapi.TransactionContextInterface, orderID string, reason string) error {
	data, err := ctx.GetStub().GetState("DEL_" + orderID)
	if err != nil || data == nil {
		return fmt.Errorf("delivery not found")
	}
	var d Delivery
	json.Unmarshal(data, &d)
	if d.Status != "IN_FLIGHT" {
		return fmt.Errorf("UAV not in flight")
	}
	d.Status   = "DEVIATED"
	d.Deviated = true
	updated, _ := json.Marshal(d)
	return ctx.GetStub().PutState("DEL_"+orderID, updated)
}

func (c *LifecycleContract) ConfirmDelivery(ctx contractapi.TransactionContextInterface, orderID string) error {
	data, err := ctx.GetStub().GetState("DEL_" + orderID)
	if err != nil || data == nil {
		return fmt.Errorf("delivery not found")
	}
	var d Delivery
	json.Unmarshal(data, &d)
	ts, _ := ctx.GetStub().GetTxTimestamp()
	d.Status      = "DELIVERED"
	d.DeliveredAt = ts.Seconds
	d.WithinSLA   = ts.Seconds <= d.SLADeadline
	updated, _ := json.Marshal(d)
	return ctx.GetStub().PutState("DEL_"+orderID, updated)
}

func (c *LifecycleContract) GetDelivery(ctx contractapi.TransactionContextInterface, orderID string) (*Delivery, error) {
	data, err := ctx.GetStub().GetState("DEL_" + orderID)
	if err != nil || data == nil {
		return nil, fmt.Errorf("delivery not found")
	}
	var d Delivery
	json.Unmarshal(data, &d)
	return &d, nil
}