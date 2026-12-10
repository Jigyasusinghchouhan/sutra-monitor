package provider

import (
	"context"

	"github.com/hashicorp/terraform-plugin-framework/datasource"
	"github.com/hashicorp/terraform-plugin-framework/datasource/schema"
	"github.com/hashicorp/terraform-plugin-framework/types"
	"github.com/sutra-monitor/terraform-provider-sutra/internal/client"
)

type serversDataSource struct{ c *client.Client }

func NewServersDataSource() datasource.DataSource { return &serversDataSource{} }

type serversItem struct {
	ID           types.String `tfsdk:"id"`
	Name         types.String `tfsdk:"name"`
	Hostname     types.String `tfsdk:"hostname"`
	Hosting      types.String `tfsdk:"hosting"`
	AgentStatus  types.String `tfsdk:"agent_status"`
	HealthStatus types.String `tfsdk:"health_status"`
}

type serversModel struct {
	ID      types.String  `tfsdk:"id"`
	Hosting types.String  `tfsdk:"hosting"`
	Servers []serversItem `tfsdk:"servers"`
}

func (d *serversDataSource) Metadata(_ context.Context, req datasource.MetadataRequest, resp *datasource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_servers"
}

func (d *serversDataSource) Schema(_ context.Context, _ datasource.SchemaRequest, resp *datasource.SchemaResponse) {
	str := func() schema.Attribute { return schema.StringAttribute{Computed: true} }
	resp.Schema = schema.Schema{
		Description: "All monitored servers, optionally filtered by hosting.",
		Attributes: map[string]schema.Attribute{
			"id":      schema.StringAttribute{Computed: true},
			"hosting": schema.StringAttribute{Optional: true, Description: "Filter: aws or on_prem."},
			"servers": schema.ListNestedAttribute{Computed: true, NestedObject: schema.NestedAttributeObject{Attributes: map[string]schema.Attribute{
				"id": str(), "name": str(), "hostname": str(), "hosting": str(), "agent_status": str(), "health_status": str(),
			}}},
		},
	}
}

func (d *serversDataSource) Configure(_ context.Context, req datasource.ConfigureRequest, resp *datasource.ConfigureResponse) {
	d.c = clientFrom(req.ProviderData, &resp.Diagnostics)
}

func (d *serversDataSource) Read(ctx context.Context, req datasource.ReadRequest, resp *datasource.ReadResponse) {
	var m serversModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &m)...)
	if resp.Diagnostics.HasError() {
		return
	}
	list, err := d.c.ListServers()
	if err != nil {
		resp.Diagnostics.AddError("Listing servers failed", err.Error())
		return
	}
	m.ID = types.StringValue("servers")
	m.Servers = []serversItem{}
	for _, s := range list {
		if !m.Hosting.IsNull() && m.Hosting.ValueString() != s.Hosting {
			continue
		}
		m.Servers = append(m.Servers, serversItem{types.StringValue(s.ID), types.StringValue(s.Name), types.StringValue(s.HostLabel),
			types.StringValue(s.Hosting), types.StringValue(s.AgentStatus), types.StringValue(s.HealthStatus)})
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, m)...)
}
